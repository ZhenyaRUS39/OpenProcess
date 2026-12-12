use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

type Checked<T> = Result<T, String>;

fn array<'a>(v: &'a Value, key: &str) -> Checked<&'a Vec<Value>> {
    v[key]
        .as_array()
        .ok_or_else(|| format!("Поле «{key}» должно содержать список."))
}

fn field<'a>(v: &'a Value, key: &str) -> Checked<&'a str> {
    v[key]
        .as_str()
        .ok_or_else(|| format!("Требуется текстовое поле «{key}»."))
}

fn optional_text(v: &Value, keys: &[&str]) -> Checked<()> {
    for &key in keys {
        if v.get(key).is_some() {
            field(v, key)?;
        }
    }
    Ok(())
}

fn string<'a>(v: &'a Value, key: &str) -> Checked<&'a str> {
    let value = field(v, key)?;
    if value.trim().is_empty() {
        return Err(format!("Заполните поле «{key}»."));
    }
    Ok(value)
}

fn hex_color(v: &Value) -> Checked<()> {
    let raw = string(v, "color")?.strip_prefix('#').unwrap_or("");
    if raw.len() == 6 && raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("Укажите цвет в формате #RRGGBB.".into())
    }
}

fn coord(v: &Value) -> Checked<()> {
    if ["x", "y"]
        .iter()
        .all(|key| v[*key].as_f64().is_some_and(f64::is_finite))
    {
        Ok(())
    } else {
        Err("Координаты x и y должны быть числами.".into())
    }
}

fn choice(v: &Value, key: &str, values: &[&str]) -> Checked<()> {
    if values.contains(&field(v, key)?) {
        Ok(())
    } else {
        Err(format!("Недопустимое значение поля «{key}»."))
    }
}

pub(super) struct BpmnStyle {
    pub(super) label: &'static str,
    header_height: usize,
}

pub(super) fn bpmn_style(code: &str) -> Option<BpmnStyle> {
    // События и шлюзы размещают подпись под фигурой: две строки занимают до 54 px.
    let event = 56 + 54;
    let gateway = 66 + 54;
    let (label, height) = match code {
        "task" => ("Задача", 74),
        "subprocess" => ("Подпроцесс", 74),
        "start" => ("Начальное событие", event),
        "intermediate" => ("Промежуточное событие", event),
        "end" => ("Конечное событие", event),
        "message" => ("Сообщение", event),
        "timer" => ("Таймер", event),
        "exclusive" => ("Исключающий шлюз", gateway),
        "parallel" => ("Параллельный шлюз", gateway),
        "inclusive" => ("Включающий шлюз", gateway),
        "eventBased" => ("Событийный шлюз", gateway),
        "ellipse" => ("Овал", 68),
        _ => return None,
    };
    Some(BpmnStyle {
        label,
        header_height: height + 32,
    })
}

fn unique_id<'a>(v: &'a Value, ids: &mut HashSet<&'a str>) -> Checked<&'a str> {
    let id = string(v, "id")?;
    if !ids.insert(id) {
        return Err(format!("Повторяется идентификатор «{id}»."));
    }
    Ok(id)
}

fn data_ids<'a>(v: &'a Value, key: &str, registry: &HashSet<&str>) -> Checked<Vec<&'a str>> {
    let mut ids = HashSet::new();
    array(v, key)?
        .iter()
        .map(|item| {
            let id = item
                .as_str()
                .ok_or_else(|| format!("В «{key}» требуется идентификатор данных."))?;
            if !registry.contains(id) {
                return Err(format!("Неизвестные данные «{id}» в «{key}»."));
            }
            if !ids.insert(id) {
                return Err(format!("Данные «{id}» повторяются в «{key}»."));
            }
            Ok(id)
        })
        .collect()
}

fn port(v: &Value) -> Checked<()> {
    choice(v, "side", &["left", "right", "top", "bottom"])?;
    match v["t"].as_f64() {
        Some(t) if (0.0..=1.0).contains(&t) => Ok(()),
        _ => Err("Положение точки крепления должно быть от 0 до 1.".into()),
    }
}

fn carries(node: &Value, side: &str, id: &str) -> bool {
    node[side]
        .as_array()
        .is_some_and(|a| a.iter().any(|value| value == id))
}

fn endpoint_data(node: &Value, side: &str, data: &[&str]) -> Checked<()> {
    for id in data {
        if !carries(node, side, id) {
            return Err(format!(
                "Данные «{id}» отсутствуют в «{side}» блока «{}».",
                field(node, "name")?
            ));
        }
    }
    Ok(())
}

pub fn validate(project: &Value) -> Checked<()> {
    if project["version"].as_u64() != Some(1) {
        return Err("Поддерживается версия проекта 1.".into());
    }
    string(project, "name")?;
    if let Some(wiki) = project.get("wiki") {
        if !wiki.is_object() {
            return Err("Поле «wiki» должно содержать объект.".into());
        }
        string(wiki, "text")?;
        field(wiki, "generatedAt")?;
    }
    if project.get("events").is_some() {
        for event in array(project, "events")? {
            for key in [
                "caseId",
                "nodeId",
                "inputVersion",
                "arrived",
                "started",
                "finished",
                "note",
            ] {
                string(event, key)?;
            }
            choice(event, "status", &["done", "returned", "rejected"])?;
        }
    }
    let mut registry = HashSet::new();
    for item in array(project, "datasets")? {
        optional_text(
            item,
            &[
                "sourceId",
                "unit",
                "valueType",
                "grain",
                "period",
                "owner",
                "keyField",
                "source",
                "sheet",
                "column",
                "sourceVersion",
            ],
        )?;
        unique_id(item, &mut registry)?;
        string(item, "name")?;
        hex_color(item)?;
    }
    let mut entity_ids = HashSet::new();
    let mut process_ids = HashSet::new();
    let mut child_processes = Vec::new();
    let mut owners = HashMap::new();
    let processes = array(project, "processes")?;
    if processes.is_empty() {
        return Err("В проекте нужен хотя бы один процесс.".into());
    }
    for process in processes {
        let pid = unique_id(process, &mut process_ids)?;
        optional_text(process, &["sourceId", "description", "participantName"])?;
        string(process, "name")?;
        let mut sections = HashSet::new();
        for section in array(process, "sections")? {
            optional_text(section, &["sourceId"])?;
            unique_id(section, &mut sections)?;
            string(section, "name")?;
            hex_color(section)?;
        }
        let mut notes = HashSet::new();
        for note in array(process, "notes")? {
            optional_text(note, &["sourceId"])?;
            unique_id(note, &mut notes)?;
            field(note, "text")?;
            coord(note)?;
        }
        let mut local = HashMap::new();
        for node in array(process, "nodes")? {
            let id = unique_id(node, &mut entity_ids)?;
            optional_text(node, &["sourceId", "bpmnElement"])?;
            if node.get("childProcessId").is_some() {
                child_processes.push((id, string(node, "childProcessId")?));
            }
            local.insert(id, node);
            owners.insert((pid, id), node);
            string(node, "name")?;
            choice(node, "kind", &["step", "input", "output"])?;
            choice(node, "shape", &["rect", "round", "cut"])?;
            if node.get("bpmnType").is_some() && bpmn_style(field(node, "bpmnType")?).is_none() {
                return Err(format!(
                    "У блока «{id}» неизвестная нотация в поле «bpmnType»."
                ));
            }
            for key in ["collapsedInputs", "collapsedOutputs"] {
                if node.get(key).is_some_and(|v| !v.is_boolean()) {
                    return Err(format!(
                        "Поле «{key}» блока «{id}» должно быть true или false."
                    ));
                }
            }
            hex_color(node)?;
            coord(node)?;
            field(node, "transformation")?;
            let section = field(node, "section")?;
            if !section.is_empty() && !sections.contains(section) {
                return Err(format!("У блока «{id}» неизвестная секция «{section}»."));
            }
            let inputs = data_ids(node, "inputs", &registry)?;
            let outputs = data_ids(node, "outputs", &registry)?;
            if node.get("constants").is_some() {
                endpoint_data(node, "outputs", &data_ids(node, "constants", &registry)?)?;
            }
            if node.get("externalInputs").is_some() {
                let mut named = HashSet::new();
                for ext in array(node, "externalInputs")? {
                    let input = string(ext, "dataId")?;
                    string(ext, "supplier")?;
                    if !inputs.contains(&input) || !named.insert(input) {
                        return Err(format!("У блока «{id}» неверный внешний вход «{input}»."));
                    }
                }
            }
            if node.get("rules").is_some() {
                for rule in array(node, "rules")? {
                    if carries(node, "constants", string(rule, "output")?) {
                        return Err(format!(
                            "У блока «{id}» константа не может зависеть от входа."
                        ));
                    }
                    if !inputs.contains(&string(rule, "input")?)
                        || !outputs.contains(&string(rule, "output")?)
                    {
                        return Err(format!(
                            "Правило блока «{id}» ссылается на неизвестный вход или выход."
                        ));
                    }
                }
            }
        }
        for edge in array(process, "edges")? {
            let id = unique_id(edge, &mut entity_ids)?;
            optional_text(edge, &["sourceId", "name", "condition", "description"])?;
            let data = data_ids(edge, "data", &registry)?;
            if edge
                .get("controlOnly")
                .is_some_and(|v| !v.is_boolean() || (v == true && !data.is_empty()))
            {
                return Err(format!(
                    "Управляющая стрелка «{id}» не может передавать данные."
                ));
            }
            hex_color(edge)?;
            choice(edge, "style", &["orthogonal", "straight", "curve"])?;
            if !edge["width"]
                .as_f64()
                .is_some_and(|n| n.is_finite() && n > 0.)
            {
                return Err(format!(
                    "Толщина стрелки «{id}» должна быть положительным числом."
                ));
            }
            for (end, attachment, loose, side) in [
                ("from", "fromPort", "fromPoint", "outputs"),
                ("to", "toPort", "toPoint", "inputs"),
            ] {
                let value = edge
                    .get(end)
                    .ok_or_else(|| format!("У стрелки «{id}» отсутствует поле «{end}»."))?;
                if value.is_null() {
                    coord(&edge[loose])?;
                } else {
                    let block = local
                        .get(string(edge, end)?)
                        .ok_or_else(|| format!("Стрелка «{id}» ссылается на неизвестный блок."))?;
                    port(&edge[attachment])?;
                    endpoint_data(block, side, &data)?;
                }
            }
        }
    }
    for (node, child) in child_processes {
        if !process_ids.contains(child) {
            return Err(format!(
                "У блока «{node}» неизвестный вложенный процесс «{child}»."
            ));
        }
    }
    for link in array(project, "links")? {
        let id = unique_id(link, &mut entity_ids)?;
        let data = data_ids(link, "data", &registry)?;
        if link["fromProcess"] == link["toProcess"] {
            return Err(format!(
                "Связь «{id}» должна соединять два разных процесса."
            ));
        }
        for (p, n, side, kind) in [
            ("fromProcess", "fromNode", "outputs", "output"),
            ("toProcess", "toNode", "inputs", "input"),
        ] {
            let block = owners
                .get(&(string(link, p)?, string(link, n)?))
                .ok_or_else(|| {
                    format!("Связь «{id}» ссылается на неизвестный процесс или блок.")
                })?;
            if block["kind"] != kind {
                return Err(format!(
                    "Связь «{id}» должна вести от выхода одного процесса ко входу другого."
                ));
            }
            endpoint_data(block, side, &data)?;
        }
    }
    Ok(())
}

// Одну колонку занимают блоки, достижимые друг из друга в цикле.
// На графе компонент каждое следующее звено смещается вправо.
fn columns(n: usize, arcs: &[(usize, usize)]) -> Vec<usize> {
    let mut next = vec![Vec::new(); n];
    let mut prev = vec![Vec::new(); n];
    for &(a, b) in arcs {
        next[a].push(b);
        prev[b].push(a);
    }
    let mut visited = vec![false; n];
    let mut finished = Vec::new();
    for i in 0..n {
        if visited[i] {
            continue;
        }
        let mut stack = vec![(i, false)];
        while let Some((v, leave)) = stack.pop() {
            if leave {
                finished.push(v);
            } else if !visited[v] {
                visited[v] = true;
                stack.push((v, true));
                stack.extend(next[v].iter().map(|&u| (u, false)));
            }
        }
    }
    let mut component = vec![usize::MAX; n];
    let mut groups = Vec::new();
    for v in finished.into_iter().rev() {
        if component[v] != usize::MAX {
            continue;
        }
        let mut group = Vec::new();
        let mut stack = vec![v];
        while let Some(x) = stack.pop() {
            if component[x] == usize::MAX {
                component[x] = groups.len();
                group.push(x);
                stack.extend(&prev[x]);
            }
        }
        groups.push(group);
    }
    let mut rank = vec![0; groups.len()];
    for (g, nodes) in groups.iter().enumerate() {
        for &x in nodes {
            for &y in &next[x] {
                let h = component[y];
                if g != h {
                    rank[h] = rank[h].max(rank[g] + 1);
                }
            }
        }
    }
    component.iter().map(|&g| rank[g]).collect()
}

pub fn auto_layout(process: &mut Value) -> Checked<()> {
    let nodes = array(process, "nodes")?;
    let mut ids = HashMap::new();
    for (i, node) in nodes.iter().enumerate() {
        if ids.insert(string(node, "id")?, i).is_some() {
            return Err("Повторяется идентификатор блока.".into());
        }
    }
    let mut arcs = Vec::new();
    for e in array(process, "edges")? {
        if e["from"].is_null() || e["to"].is_null() {
            continue;
        }
        let pair = ids
            .get(string(e, "from")?)
            .zip(ids.get(string(e, "to")?))
            .ok_or("Стрелка ссылается на неизвестный блок.")?;
        arcs.push((*pair.0, *pair.1));
    }
    let cols = columns(nodes.len(), &arcs);
    let mut next_y = HashMap::new();
    for (node, col) in process["nodes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(cols)
    {
        let mut rows = 0;
        for (side, collapsed) in [
            ("inputs", "collapsedInputs"),
            ("outputs", "collapsedOutputs"),
        ] {
            if node[collapsed] != true {
                rows += array(node, side)?.len();
            }
        }
        let header = node["bpmnType"]
            .as_str()
            .and_then(bpmn_style)
            .map_or(41 + 2 * 22, |style| style.header_height);
        let max_height = header + 2 * 23 + 12 + rows * 18;
        let y = next_y.entry(col).or_insert(70);
        node["x"] = json!(70 + col * 330);
        node["y"] = json!(*y);
        *y += max_height + 44;
    }
    Ok(())
}

struct Route<'a> {
    id: &'a str,
    from: usize,
    to: usize,
    data: &'a [Value],
    link: bool,
}

#[cfg(test)]
pub fn trace(
    project: &Value,
    process_id: &str,
    node_id: &str,
    data_id: &str,
    direction: &str,
) -> Checked<Value> {
    trace_port(project, process_id, node_id, data_id, direction, None)
}

pub fn trace_port(
    project: &Value,
    process_id: &str,
    node_id: &str,
    data_id: &str,
    direction: &str,
    seed_side: Option<&str>,
) -> Checked<Value> {
    validate(project)?;
    if !["both", "upstream", "downstream"].contains(&direction) {
        return Err("Неизвестное направление трассировки.".into());
    }
    let mut nodes = Vec::new();
    let mut indices = HashMap::new();
    for process in array(project, "processes")? {
        let pid = field(process, "id")?;
        for node in array(process, "nodes")? {
            indices.insert(field(node, "id")?, nodes.len());
            nodes.push((pid, node));
        }
    }
    let &seed = indices
        .get(node_id)
        .ok_or("Блок для трассировки не найден.")?;
    if nodes[seed].0 != process_id {
        return Err("Выбранный блок принадлежит другому процессу.".into());
    }
    if !["inputs", "outputs"]
        .iter()
        .any(|&side| seed_side.is_none_or(|s| s == side) && carries(nodes[seed].1, side, data_id))
    {
        return Err("Выберите входные или выходные данные этого блока.".into());
    }
    let mut routes = Vec::new();
    for process in array(project, "processes")? {
        for e in array(process, "edges")? {
            if let (Some(a), Some(b)) = (e["from"].as_str(), e["to"].as_str()) {
                routes.push(Route {
                    id: field(e, "id")?,
                    from: indices[a],
                    to: indices[b],
                    data: array(e, "data")?,
                    link: false,
                });
            }
        }
    }
    for e in array(project, "links")? {
        routes.push(Route {
            id: field(e, "id")?,
            from: indices[field(e, "fromNode")?],
            to: indices[field(e, "toNode")?],
            data: array(e, "data")?,
            link: true,
        });
    }
    let mut incoming = vec![Vec::new(); nodes.len()];
    let mut outgoing = vec![Vec::new(); nodes.len()];
    for (i, e) in routes.iter().enumerate() {
        outgoing[e.from].push(i);
        incoming[e.to].push(i);
    }
    let mut used: BTreeMap<usize, HashSet<&str>> = BTreeMap::new();
    let mut inputs = vec![HashSet::new(); nodes.len()];
    let mut outputs = vec![HashSet::new(); nodes.len()];
    // Не меняем направление посередине маршрута: параллельные потребители
    // общего источника не являются предками выбранного результата.
    for forward in [false, true] {
        if (forward && direction == "upstream") || (!forward && direction == "downstream") {
            continue;
        }
        let mut queue = VecDeque::new();
        let mut seen = HashSet::new();
        for (output, side) in [(false, "inputs"), (true, "outputs")] {
            if seed_side.is_none_or(|s| s == side) && carries(nodes[seed].1, side, data_id) {
                queue.push_back((seed, output, data_id));
            }
        }
        while let Some((idx, output, data)) = queue.pop_front() {
            if !seen.insert((idx, output, data)) {
                continue;
            }
            if output {
                outputs[idx].insert(data);
            } else {
                inputs[idx].insert(data);
            }
            let node = nodes[idx].1;
            if forward == output {
                let adjacent = if forward {
                    &outgoing[idx]
                } else {
                    &incoming[idx]
                };
                for &r in adjacent {
                    let edge = &routes[r];
                    if edge.data.iter().any(|d| d == data) {
                        used.entry(r).or_default().insert(data);
                        queue.push_back((if forward { edge.to } else { edge.from }, !output, data));
                    }
                }
            } else if output && carries(node, "constants", data) {
                continue;
            } else if let Some(rules) = node["rules"].as_array() {
                let (source, target) = if forward {
                    ("input", "output")
                } else {
                    ("output", "input")
                };
                for rule in rules {
                    if rule[source] == data {
                        queue.push_back((idx, !output, field(rule, target)?));
                    }
                }
            } else {
                let targets = if forward { "outputs" } else { "inputs" };
                for next in array(node, targets)? {
                    if forward && carries(node, "constants", next.as_str().unwrap()) {
                        continue;
                    }
                    queue.push_back((idx, !output, next.as_str().unwrap()));
                }
            }
        }
    }
    let arcs = used
        .keys()
        .map(|&i| (routes[i].from, routes[i].to))
        .collect::<Vec<_>>();
    let cols = columns(nodes.len(), &arcs);
    let mut touched: Vec<_> = (0..nodes.len())
        .filter(|&i| !inputs[i].is_empty() || !outputs[i].is_empty())
        .collect();
    touched.sort_by_key(|&i| (cols[i], i));
    let mut steps = Vec::new();
    let mut result_nodes = Vec::new();
    for i in touched {
        let (pid, node) = nodes[i];
        let filtered = |side: &str, ids: &HashSet<&str>| {
            node[side]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| ids.contains(v.as_str().unwrap()))
                .collect::<Vec<_>>()
        };
        result_nodes.push(&node["id"]);
        steps.push(
            json!({"processId":pid,"nodeId":node["id"],"column":cols[i],"transformation":node["transformation"],
            "inputs":filtered("inputs",&inputs[i]),"outputs":filtered("outputs",&outputs[i])}),
        );
    }
    let connections: Vec<_> = used
        .iter()
        .map(|(&i, values)| {
            let route = &routes[i];
            let data: Vec<_> = route
                .data
                .iter()
                .filter(|v| values.contains(v.as_str().unwrap()))
                .collect();
            json!({"from":nodes[route.from].1["id"], "to":nodes[route.to].1["id"], "data":data})
        })
        .collect();
    let (links, edges): (Vec<_>, Vec<_>) = used.keys().map(|&i| &routes[i]).partition(|r| r.link);
    Ok(
        json!({"nodes":result_nodes, "steps":steps, "connections":connections,
        "edges":edges.into_iter().map(|r|r.id).collect::<Vec<_>>(),
        "links":links.into_iter().map(|r|r.id).collect::<Vec<_>>()}),
    )
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
