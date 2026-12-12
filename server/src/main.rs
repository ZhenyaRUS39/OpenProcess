mod bpmn_import;
mod diagnostics;
mod export;
mod http;
mod mcp;
mod model;
mod network;
mod scenario;
mod store;
mod wiki;

use http::{Reply, Request};
use serde_json::{json, Value};
use std::{
    env, io,
    net::{TcpStream, ToSocketAddrs, UdpSocket},
    path::PathBuf,
    process::Command,
    sync::Mutex,
    thread,
    time::Duration,
};

const BODY_LIMIT: usize = 4 * 1024 * 1024;
const FILES: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/assets.rs"));
const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

struct App {
    store: Mutex<store::Store>,
    ai: wiki::Wiki,
    hosts: Vec<String>,
    urls: Vec<String>,
    port: u16,
    port_override: bool,
    network: Mutex<network::Settings>,
}

fn static_file(path: &str) -> Result<Reply, Reply> {
    let path = if path == "/" { "/index.html" } else { path };
    let (_, bytes) = FILES
        .iter()
        .find(|(name, _)| *name == path)
        .ok_or_else(|| Reply::error(404, "Файл не найден."))?;
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ico" => "image/x-icon",
        "json" => "application/json",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    };
    Ok(Reply::bytes(200, mime, bytes.to_vec()))
}

fn invalid(message: String) -> Reply {
    Reply::error(422, &message)
}

fn field<'a>(data: &'a Value, name: &str) -> Result<&'a str, Reply> {
    data[name]
        .as_str()
        .ok_or_else(|| invalid(format!("Отсутствует поле {name}.")))
}

impl App {
    fn respond(&self, request: Request) -> Result<Reply, Reply> {
        let path = request.path.as_str();
        if path == "/mcp" {
            self.network
                .lock()
                .unwrap()
                .authorize(request.authorization.as_deref())?;
            return Ok(mcp::handle(&request, &self.store));
        }
        if path == "/api/network-settings" {
            let mut settings = self.network.lock().unwrap();
            let token = match request.method.as_str() {
                "GET" => None,
                "PUT" if !request.local => {
                    return Err(Reply::error(
                        403,
                        "Менять настройки сети можно на компьютере сервера.",
                    ))
                }
                "PUT" => {
                    let values = serde_json::from_slice(&request.body)
                        .map_err(|_| Reply::error(400, "Некорректный JSON."))?;
                    settings.save(&values, self.port)?
                }
                _ => return Err(Reply::error(405, "Неверный метод запроса.")),
            };
            let mut value = json!({"port":settings.port,"activePort":self.port,"portOverride":self.port_override,
                "mcpEnabled":settings.enabled(),"canEdit":request.local,"lanUrls":self.urls});
            if let Some(key) = token {
                value["token"] = json!(key);
            }
            return Ok(Reply::json(200, &value));
        }
        if path == "/api/ai-settings" {
            return match request.method.as_str() {
                "GET" => Ok(self.ai.settings()),
                "PUT" => {
                    let values = serde_json::from_slice(&request.body)
                        .map_err(|_| Reply::error(400, "Некорректный JSON."))?;
                    self.ai.save_settings(&values)
                }
                _ => Err(Reply::error(405, "Неверный метод запроса.")),
            };
        }
        if request.method == "GET" {
            return match path {
                "/api/project" => Ok(self.store.lock().unwrap().get()),
                "/api/status" => Ok(Reply::json(
                    200,
                    &json!({"aiConfigured":self.ai.configured(),"lanUrls":self.urls}),
                )),
                _ if path.starts_with("/api/") => {
                    Err(Reply::error(405, "Для этого адреса требуется POST."))
                }
                _ => static_file(path),
            };
        }
        let expected = match path {
            "/api/project" => "PUT",
            "/api/validate" | "/api/trace" | "/api/layout" | "/api/excel" | "/api/wiki"
            | "/api/import-bpmn" | "/api/diagnostics" | "/api/scenario" => "POST",
            _ => return Err(Reply::error(404, "Адрес не найден.")),
        };
        if request.method != expected {
            return Err(Reply::error(405, "Неверный метод запроса."));
        }
        let mut data: Value = serde_json::from_slice(&request.body)
            .map_err(|_| Reply::error(400, "Некорректный JSON."))?;
        if path == "/api/import-bpmn" {
            let result = bpmn_import::import(
                field(&data, "xml")?,
                field(&data, "prefix")?,
                field(&data, "fileName")?,
            )
            .map_err(invalid)?;
            return Ok(Reply::json(200, &result));
        }
        model::validate(&data["project"]).map_err(invalid)?;
        match path {
            "/api/project" => {
                let revision = data["revision"]
                    .as_u64()
                    .ok_or_else(|| Reply::error(400, "Нужен целочисленный номер версии."))?;
                self.store
                    .lock()
                    .unwrap()
                    .save(revision, data["project"].take())
                    .map(|revision| Reply::json(200, &json!({"revision":revision})))
                    .map_err(store::SaveError::reply)
            }
            "/api/validate" => Ok(Reply::json(200, &json!({"valid":true}))),
            "/api/diagnostics" => Ok(Reply::json(
                200,
                &diagnostics::analyze(&data["project"]).map_err(invalid)?,
            )),
            "/api/scenario" => Ok(Reply::json(
                200,
                &scenario::calculate(&data).map_err(invalid)?,
            )),
            "/api/trace" => {
                let mut traced = model::trace_port(
                    &data["project"],
                    field(&data, "processId")?,
                    field(&data, "nodeId")?,
                    field(&data, "dataId")?,
                    field(&data, "direction")?,
                    data["side"].as_str(),
                )
                .map_err(invalid)?;
                if data["includeValues"] == true {
                    match scenario::readings(&data["project"]) {
                        Ok(values) => traced["readings"] = values,
                        Err(error) => traced["calculationError"] = json!(error),
                    }
                }
                Ok(Reply::json(200, &traced))
            }
            "/api/layout" => {
                let id = field(&data, "processId")?.to_string();
                let process = data["project"]["processes"]
                    .as_array_mut()
                    .and_then(|list| list.iter_mut().find(|p| p["id"].as_str() == Some(&id)))
                    .ok_or_else(|| invalid("Процесс не найден.".into()))?;
                model::auto_layout(process).map_err(invalid)?;
                Ok(Reply::json(200, &json!({"process":process})))
            }
            "/api/excel" => Ok(Reply::bytes(
                200,
                XLSX,
                export::xlsx(&data["project"]).map_err(invalid)?,
            )),
            "/api/wiki" => {
                if let Some(project) = data["project"].as_object_mut() {
                    project.remove("wiki");
                    project.remove("events");
                    project.remove("scenarioHistory");
                    if let Some(items) = project.get_mut("datasets").and_then(Value::as_array_mut) {
                        for item in items {
                            if let Some(rule) = item.get_mut("calc").and_then(Value::as_object_mut)
                            {
                                rule.remove("rows");
                            }
                        }
                    }
                }
                self.ai.generate(&data["project"])
            }
            _ => unreachable!(),
        }
    }

    fn connection(&self, mut socket: TcpStream) {
        if socket
            .set_write_timeout(Some(Duration::from_secs(8)))
            .is_err()
        {
            return;
        }
        let reply = http::receive(&mut socket, &self.hosts, self.port)
            .and_then(|request| self.respond(request))
            .unwrap_or_else(|error| error);
        let _ = reply.send(&mut socket);
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let mut port_override: Option<u16> = None;
    let mut dir = env::current_exe()?
        .parent()
        .ok_or("Не найдена папка приложения.")?
        .join("data");
    let mut browser = true;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--port") => {
                port_override = Some(
                    args.next()
                        .and_then(|p| p.to_str()?.parse().ok())
                        .filter(|n| *n > 0)
                        .ok_or("Укажите порт от 1 до 65535.")?,
                );
            }
            Some("--data-dir") => {
                dir = PathBuf::from(args.next().ok_or("Укажите путь к папке данных.")?)
            }
            Some("--no-browser") => browser = false,
            Some("--help") | Some("-h") => {
                println!("OpenProcess.exe [--port 8765] [--data-dir PATH] [--no-browser]");
                return Ok(());
            }
            _ => return Err(format!("Неизвестный параметр {}", arg.to_string_lossy()).into()),
        }
    }
    let store = store::Store::open(dir.clone())
        .map_err(|e| io::Error::other(format!("{}: {e}", dir.display())))?;
    let network = network::Settings::open(&dir)?;
    let port = port_override.unwrap_or(network.port);
    let listener = network::listen(port)
        .map_err(|e| io::Error::other(format!("Не удалось открыть порт {port}: {e}")))?;
    let name = env::var("COMPUTERNAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_default();
    let mut hosts = vec!["localhost".to_owned()];
    let mut urls = Vec::new();
    if !name.is_empty() {
        hosts.push(name.clone());
        if let Ok(addrs) = (name.as_str(), port).to_socket_addrs() {
            urls.extend(
                addrs
                    .filter(|a| a.is_ipv4() && !a.ip().is_loopback())
                    .map(|a| format!("http://{a}")),
            );
        }
        urls.sort();
        urls.dedup();
        urls.push(format!("http://{name}:{port}"));
    }
    // Ask the routing table for the preferred IPv4 interface; UDP connect sends no payload.
    if let Ok(addr) = UdpSocket::bind("0.0.0.0:0").and_then(|s| {
        s.connect("192.0.2.1:9")?;
        s.local_addr()
    }) {
        if !addr.ip().is_loopback() && !addr.ip().is_unspecified() {
            let preferred = format!("http://{}:{port}", addr.ip());
            urls.retain(|u| u != &preferred);
            urls.insert(0, preferred);
        }
    }
    let local = format!("http://127.0.0.1:{port}");
    for ip in network::lan_addresses().into_iter().rev() {
        let addr = format!("http://{ip}:{port}");
        urls.retain(|u| u != &addr);
        urls.insert(0, addr);
    }
    println!("OpenProcess\nНа этом компьютере: {local}");
    for url in &urls {
        println!("В локальной сети: {url}");
    }
    println!(
        "Папка данных: {}\nДля остановки нажмите Ctrl+C.",
        dir.display()
    );
    if browser {
        let explorer = PathBuf::from(env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into()))
            .join("explorer.exe");
        let start_url = urls.first().unwrap_or(&local);
        if let Err(e) = Command::new(explorer).arg(start_url).spawn() {
            eprintln!("Откройте {start_url} в браузере. {e}");
        }
    }
    let app = App {
        store: Mutex::new(store),
        ai: wiki::Wiki::open(dir),
        hosts,
        urls,
        port,
        port_override: port_override.is_some(),
        network: Mutex::new(network),
    };
    thread::scope(|scope| {
        for _ in 0..12 {
            scope.spawn(|| {
                for stream in listener.incoming() {
                    match stream {
                        Ok(socket) => app.connection(socket),
                        Err(e) => {
                            eprintln!("Ошибка соединения: {e}");
                            thread::sleep(Duration::from_millis(100));
                        }
                    }
                }
            });
        }
    });
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("OpenProcess: {error}");
        std::process::exit(1);
    }
}
