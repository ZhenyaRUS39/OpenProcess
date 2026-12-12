use crate::{http::Request, model, store::Store, Reply};
use serde_json::{json, Value};
use std::sync::Mutex;

const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];

fn catalog() -> Value {
    let tool = |name, description, properties: Value, required: &[&str]| {
        json!({
            "name": name, "description": description,
            "inputSchema": {"type":"object","properties":properties,"required":required,"additionalProperties":false},
            "annotations":{"readOnlyHint":name != "save_project"}
        })
    };
    let id = json!({"type":"string","minLength":1});
    json!({"tools":[
        tool("list_processes", "Список процессов текущего проекта с идентификаторами.", json!({}), &[]),
        tool("get_project", "Полная модель проекта, каталог данных и номер сохранённой версии.", json!({}), &[]),
        tool("save_project", "Сохранить полную отредактированную модель. Передайте project и revision из get_project, сохраняя идентификаторы и остальные процессы. При конфликте заново получите модель и объедините изменения.",
            json!({"project":{"type":"object"},"revision":{"type":"integer","minimum":0}}), &["project","revision"]),
        tool("get_process", "Блоки, стрелки и преобразования одного процесса.", json!({"processId":id}), &["processId"]),
        tool("trace_data", "Проследить набор данных до источников или потребителей через границы процессов.",
            json!({"processId":id,"nodeId":id,"dataId":id,"side":{"type":"string","enum":["inputs","outputs"]},"direction":{"type":"string","enum":["upstream","downstream","both"]}}),
            &["processId","nodeId","dataId","direction"]),
        tool("check_project", "Проверить модель, найти разрывы и затронутые результаты.", json!({}), &[]),
        tool("simulate", "Сравнить исходные значения с черновым изменением правил без записи. В overrides передайте массив {dataId,calc}.", json!({"overrides":{"type":"array","items":{"type":"object","properties":{"dataId":id,"calc":{"type":"object"}},"required":["dataId","calc"]}}}), &[])
    ]})
}

fn tool_result(name: &str, args: &Value, store: &Mutex<Store>) -> Result<Value, String> {
    if name == "save_project" {
        let revision = args["revision"]
            .as_u64()
            .ok_or("Нужен целочисленный номер версии.")?;
        model::validate(&args["project"])?;
        let next = store
            .lock()
            .unwrap()
            .save(revision, args["project"].clone())
            .map_err(|e| e.message())?;
        return Ok(json!({"revision":next}));
    }
    let store = store.lock().unwrap();
    let snapshot = store.snapshot();
    let project = &snapshot["project"];
    if name == "get_project" {
        return Ok(snapshot.clone());
    }
    if project.is_null() {
        return Err("На сервере пока нет сохранённого проекта.".into());
    }
    let field = |key: &str| {
        args[key]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| format!("Укажите {key}."))
    };
    let processes = project["processes"].as_array().unwrap();
    match name {
        "list_processes" => Ok(json!(processes
            .iter()
            .map(|p| json!({"id":p["id"],"name":p["name"]}))
            .collect::<Vec<_>>())),
        "get_process" => {
            let id = field("processId")?;
            processes
                .iter()
                .find(|p| p["id"] == id)
                .cloned()
                .ok_or("Процесс не найден.".into())
        }
        "check_project" => crate::diagnostics::analyze(project),
        "simulate" => crate::scenario::calculate(
            &json!({"project":project,"overrides":args.get("overrides").cloned().unwrap_or(json!([]))}),
        ),
        "trace_data" => model::trace_port(
            project,
            field("processId")?,
            field("nodeId")?,
            field("dataId")?,
            field("direction")?,
            args["side"].as_str(),
        ),
        _ => Err("Неизвестный инструмент.".into()),
    }
}

fn error(status: u16, id: &Value, code: i32, message: &str) -> Reply {
    Reply::json(
        status,
        &json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}),
    )
}

pub fn handle(request: &Request, store: &Mutex<Store>) -> Reply {
    if request.method != "POST" {
        return Reply::error(405, "MCP принимает POST. Поток SSE не используется.")
            .header("Allow", "POST");
    }
    if request
        .protocol
        .as_deref()
        .is_some_and(|p| !VERSIONS.contains(&p))
    {
        return error(
            400,
            &Value::Null,
            -32600,
            "Неподдерживаемая версия протокола MCP.",
        );
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&request.body) else {
        return error(400, &Value::Null, -32700, "Некорректный JSON.");
    };
    let id = &msg["id"];
    if msg["jsonrpc"] != "2.0"
        || msg.get("id").is_some() && !(id.is_string() || id.is_i64() || id.is_u64())
    {
        return error(400, &Value::Null, -32600, "Некорректный запрос JSON-RPC.");
    }
    let Some(method) = msg["method"].as_str() else {
        return error(400, id, -32600, "Ожидается запрос MCP с полем method.");
    };
    if id.is_null() {
        return if method.starts_with("notifications/") {
            Reply::bytes(202, "application/json", Vec::new())
        } else {
            error(400, id, -32600, "У запроса отсутствует id.")
        };
    }
    let params = &msg["params"];
    let result = match method {
        "initialize" => {
            let Some(requested) = params["protocolVersion"].as_str() else {
                return error(200, id, -32602, "Укажите protocolVersion.");
            };
            let version = if VERSIONS.contains(&requested) {
                requested
            } else {
                VERSIONS[0]
            };
            json!({"protocolVersion":version,"capabilities":{"tools":{}},
                "serverInfo":{"name":"OpenProcess","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => catalog(),
        "tools/call" => {
            let Some(name) = params["name"].as_str() else {
                return error(200, id, -32602, "Укажите имя инструмента.");
            };
            let tools = catalog();
            let Some(tool) = tools["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["name"] == name)
            else {
                return error(200, id, -32602, "Неизвестный инструмент.");
            };
            let empty = json!({});
            let args = params.get("arguments").unwrap_or(&empty);
            let schema = &tool["inputSchema"];
            if !args.is_object()
                || args
                    .as_object()
                    .unwrap()
                    .keys()
                    .any(|k| schema["properties"].get(k).is_none())
                || schema["required"].as_array().unwrap().iter().any(|k| {
                    let key = k.as_str().unwrap();
                    let v = &args[key];
                    match schema["properties"][key]["type"].as_str() {
                        Some("string") => !v.is_string(),
                        Some("integer") => v.as_u64().is_none(),
                        Some("object") => !v.is_object(),
                        _ => true,
                    }
                })
            {
                return error(200, id, -32602, "Проверьте аргументы инструмента.");
            }
            match tool_result(name, args, store) {
                Ok(value) => json!({"content":[{"type":"text","text":value.to_string()}]}),
                Err(message) => json!({"isError":true,"content":[{"type":"text","text":message}]}),
            }
        }
        _ => return error(200, id, -32601, "Метод MCP не найден."),
    };
    Reply::json(200, &json!({"jsonrpc":"2.0","id":id,"result":result}))
}
