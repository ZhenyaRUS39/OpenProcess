//! Проверка полной модели. Фильтры и свёрнутые строки существуют только в редакторе.
use crate::model;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

// (блок, данные, выход). Даже если идентификаторы совпадают, вход и выход
// связаны только через правило. Пустой id зарезервирован для общего правила.
type Port<'a> = (&'a str, &'a str, bool);

#[derive(Default)]
struct Graph<'a> {
    next: HashMap<Port<'a>, Vec<Port<'a>>>,
    prev: HashMap<Port<'a>, Vec<Port<'a>>>,
}

impl<'a> Graph<'a> {
    fn connect(&mut self, from: Port<'a>, to: Port<'a>) {
        self.next.entry(from).or_default().push(to);
        self.prev.entry(to).or_default().push(from);
    }

    // Одна задача на компоненту взаимно достижимых портов. Обход без рекурсии
    // работает и для длинных цепочек, и для возврата в тот же блок.
    fn cycles(&self) -> Vec<Vec<Port<'a>>> {
        let mut seen = HashSet::new();
        let mut order = Vec::new();
        for &start in self.next.keys() {
            let mut stack = vec![(start, false)];
            while let Some((p, leave)) = stack.pop() {
                if leave {
                    order.push(p);
                } else if seen.insert(p) {
                    stack.push((p, true));
                    if let Some(next) = self.next.get(&p) {
                        stack.extend(next.iter().map(|&q| (q, false)));
                    }
                }
            }
        }
        seen.clear();
        let mut cycles = Vec::new();
        for start in order.into_iter().rev() {
            if !seen.insert(start) {
                continue;
            }
            let mut stack = vec![start];
            let mut group = vec![];
            let mut size = 0;
            while let Some(p) = stack.pop() {
                size += 1;
                if p.2 {
                    group.push(p);
                }
                if let Some(prev) = self.prev.get(&p) {
                    for &q in prev {
                        if seen.insert(q) {
                            stack.push(q);
                        }
                    }
                }
            }
            // У одиночного выхода в компоненте должен быть и свой вход.
            if !group.is_empty() && size > 1 {
                group.sort_unstable();
                cycles.push(group);
            }
        }
        cycles.sort_unstable();
        cycles
    }
}

struct Check<'a> {
    graph: Graph<'a>,
    nodes: HashMap<&'a str, (&'a str, &'a Value)>,
    exceptions: HashMap<&'a str, &'a str>,
    issues: Vec<Value>,
}

impl<'a> Check<'a> {
    fn add(
        &mut self,
        kind: &str,
        level: &str,
        message: &str,
        at: Port<'a>,
        route: Option<&Value>,
        starts: &[Port<'a>],
    ) {
        let (node, data, _) = at;
        let edge = route.map(|r| text(&r["id"]));
        let pid = self.nodes.get(node).map_or("", |n| n.0);
        // Изменение состава входов или поставщиков требует повторной проверки.
        // Простое переименование блока или данных сохраняет подтверждение.
        let context = match kind {
            "implicitRule" => {
                let block = self.nodes[node].1;
                json!([block["inputs"], block["outputs"], block["constants"]])
            }
            "ambiguousSource" => {
                let mut sources = self.graph.prev.get(&at).cloned().unwrap_or_default();
                sources.sort_unstable();
                sources.dedup();
                let external = list(&self.nodes[node].1["externalInputs"])
                    .iter()
                    .find(|e| e["dataId"] == data);
                json!([sources, external])
            }
            "cycle" => json!(starts),
            _ => Value::Null,
        };
        let id = json!([kind, pid, node, data, edge, context]).to_string();
        let reason = self.exceptions.get(id.as_str()).copied().unwrap_or("");
        let mut touched = BTreeSet::new();
        let mut results = Vec::new();
        let mut seen = HashSet::new();
        let mut stack = starts.to_vec();
        while let Some(p @ (n, d, output)) = stack.pop() {
            if !seen.insert(p) {
                continue;
            }
            let (process, block) = self.nodes[n];
            touched.insert(n);
            let next = self.graph.next.get(&p);
            if let Some(next) = next {
                stack.extend(next);
            }
            if (output && (block["kind"] == "output" || next.is_none()))
                || (!output && !d.is_empty() && list(&block["outputs"]).is_empty())
            {
                results.push(json!({"processId":process, "nodeId":n, "dataId":d}));
            }
        }
        touched.remove(node);
        self.issues.push(json!({
            "id":id, "level":level, "kind":kind, "message":message, "processId":pid,
            "nodeId":(!node.is_empty()).then_some(node), "dataId":(!data.is_empty()).then_some(data),
            "edgeId":edge, "link":route.is_some_and(|r|r.get("fromNode").is_some()),
            "confirmed":!reason.is_empty(), "reason":reason, "affected":results, "affectedNodeIds":touched
        }));
    }
}

pub fn analyze(project: &Value) -> Result<Value, String> {
    model::validate(project)?;
    let processes = list(&project["processes"]);
    let datasets: HashMap<_, _> = list(&project["datasets"])
        .iter()
        .map(|d| (text(&d["id"]), d))
        .collect();
    let mut check = Check {
        graph: Graph::default(),
        nodes: HashMap::new(),
        exceptions: list(&project["diagnosticExceptions"])
            .iter()
            .filter_map(|item| {
                let reason = text(&item["reason"]).trim();
                (!reason.is_empty()).then(|| (text(&item["id"]), reason))
            })
            .collect(),
        issues: vec![],
    };
    let mut routes = Vec::new();
    let mut totals = json!({"explicit":0, "implicit":0, "constant":0, "external":0, "controlOnly":0, "conditional":0});
    let mut count = |key: &str| totals[key] = json!(totals[key].as_u64().unwrap() + 1);
    for proc in processes {
        let pid = text(&proc["id"]);
        for n in list(&proc["nodes"]) {
            let node = text(&n["id"]);
            check.nodes.insert(node, (pid, n));
            let constants: HashSet<_> = list(&n["constants"]).iter().map(text).collect();
            let inputs = list(&n["inputs"]);
            let outputs = list(&n["outputs"]);
            let explicit = n["rules"].is_array();
            if explicit {
                for r in list(&n["rules"]) {
                    let d = text(&r["output"]);
                    if !constants.contains(d) {
                        check
                            .graph
                            .connect((node, text(&r["input"]), false), (node, d, true));
                    }
                }
            } else if outputs.len() > constants.len() {
                // Для N входов и M выходов достаточно N+M дуг вместо N*M.
                for d in inputs {
                    check
                        .graph
                        .connect((node, text(d), false), (node, "", false));
                }
            }
            for d in outputs.iter().map(text) {
                let out = (node, d, true);
                if constants.contains(d) {
                    count("constant");
                } else if check.graph.prev.contains_key(&out) {
                    count("explicit");
                } else if !explicit && !inputs.is_empty() {
                    count("implicit");
                    check.graph.connect((node, "", false), out);
                }
            }
        }
        for edge in list(&proc["edges"]) {
            routes.push((pid, edge, text(&edge["from"]), text(&edge["to"])));
        }
    }
    for link in list(&project["links"]) {
        routes.push((
            text(&link["toProcess"]),
            link,
            text(&link["fromNode"]),
            text(&link["toNode"]),
        ));
    }
    for &(_, edge, from, to) in &routes {
        if !from.is_empty() && !to.is_empty() && edge["controlOnly"] != true {
            for d in list(&edge["data"]).iter().map(text) {
                check.graph.connect((from, d, true), (to, d, false));
            }
        }
    }

    // Сначала находим корневые разрывы. Пустая стрелка и невостребованный
    // выход, которыми объясняется этот же разрыв, не создают отдельных задач.
    let mut unsupplied = HashSet::new();
    for proc in processes {
        for n in list(&proc["nodes"]) {
            let node = text(&n["id"]);
            let inputs = list(&n["inputs"]);
            let outputs = list(&n["outputs"]);
            let external: HashSet<_> = list(&n["externalInputs"])
                .iter()
                .filter(|e| !text(&e["supplier"]).trim().is_empty())
                .map(|e| text(&e["dataId"]))
                .collect();
            for d in inputs.iter().map(text) {
                let input = (node, d, false);
                let supplied = external.contains(d);
                if supplied {
                    count("external");
                }
                let sources: HashSet<_> =
                    check.graph.prev.get(&input).into_iter().flatten().collect();
                match sources.len() + usize::from(supplied) {
                    0 => {
                        unsupplied.insert(input);
                        check.add("missingInput", "error", "У входа нет поставщика данных.", input, None, &[input]);
                    }
                    1 => {}
                    _ => check.add("ambiguousSource", "warning", "У входа несколько поставщиков. Проверьте условия выбора или объединения данных.", input, None, &[input]),
                }
            }
            let mut implicit = Vec::new();
            for d in outputs.iter().map(text) {
                let out = (node, d, true);
                if list(&n["constants"]).iter().any(|item| item == d) {
                    continue;
                }
                if inputs.is_empty() {
                    let dataset = datasets[d];
                    if text(&dataset["source"]).trim().is_empty() {
                        if ["sheet", "column"]
                            .iter()
                            .any(|&k| !text(&dataset[k]).trim().is_empty())
                        {
                            check.add(
                                "incompleteSource",
                                "warning",
                                "Указан лист или столбец, но в паспорте нет файла или системы.",
                                out,
                                None,
                                &[out],
                            );
                        } else if n["kind"] != "input"
                            && text(&n["transformation"]).trim().is_empty()
                        {
                            check.add("missingSource", "warning", "Блок выдаёт данные без входов. Укажите источник, опишите ввод или отметьте константу.", out, None, &[out]);
                        }
                    }
                } else if !check.graph.prev.contains_key(&out) {
                    check.add(
                        "missingRule",
                        "error",
                        "Для выхода не выбраны входы. Задайте зависимость или отметьте константу.",
                        out,
                        None,
                        &[out],
                    );
                } else if !n["rules"].is_array() && inputs.len() > 1 {
                    implicit.push(out);
                }
            }
            if !implicit.is_empty() {
                check.add("implicitRule","warning","По умолчанию все входы влияют на каждый зависимый выход. Уточните правило для каждого выхода.",
                    (node,"",false), None, &implicit);
            }
        }
    }
    let mut explained = HashSet::new();
    for &(pid, edge, from, to) in &routes {
        let at = (if to.is_empty() { from } else { to }, "", false);
        let data = list(&edge["data"]);
        if from.is_empty() || to.is_empty() {
            let starts: Vec<_> = data
                .iter()
                .map(|d| (to, text(d), false))
                .filter(|_| !to.is_empty())
                .collect();
            explained.extend(data.iter().map(|d| (from, text(d), true)));
            if starts.is_empty() || !starts.iter().all(|p| unsupplied.contains(p)) {
                check.add(
                    "looseEdge",
                    "warning",
                    "У стрелки свободный конец. Проверьте источник и получателя.",
                    at,
                    Some(edge),
                    &starts,
                );
                if at.0.is_empty() {
                    check.issues.last_mut().unwrap()["processId"] = json!(pid);
                }
            }
            continue;
        }
        let condition = text(&edge["condition"]).trim();
        // Старый импорт BPMN сохранял sourceId и bpmnElement, но не controlOnly.
        let control = edge["controlOnly"].as_bool().unwrap_or_else(|| {
            data.is_empty()
                && edge.get("sourceId").is_some()
                && check.nodes[from].1.get("bpmnElement").is_some()
        });
        if control {
            count("controlOnly");
        }
        if !condition.is_empty() {
            count("conditional");
            let starts: Vec<_> = data.iter().map(|d| (to, text(d), false)).collect();
            check.add("condition", "info", condition, at, Some(edge), &starts);
        } else if control {
            check.add(
                "controlOnly",
                "info",
                "Только порядок выполнения. Данные не передаются.",
                at,
                Some(edge),
                &[],
            );
        }
        if !control {
            let mut covers_gap = false;
            for d in list(&check.nodes[from].1["outputs"]).iter().map(text) {
                if unsupplied.contains(&(to, d, false)) {
                    explained.insert((from, d, true));
                    covers_gap = true;
                }
            }
            if data.is_empty() && !covers_gap {
                let message = if edge.get("fromNode").is_some() {
                    "Связь процессов пуста. Выберите передаваемые данные."
                } else {
                    "Связь не передаёт данные. Выберите данные или оставьте только порядок выполнения."
                };
                check.add("emptyEdge", "warning", message, at, Some(edge), &[]);
            }
        }
    }
    for proc in processes {
        for n in list(&proc["nodes"]) {
            if n["kind"] == "output" {
                continue;
            }
            for d in list(&n["outputs"]).iter().map(text) {
                let out = (text(&n["id"]), d, true);
                if !check.graph.next.contains_key(&out) && !explained.contains(&out) {
                    check.add("unusedOutput", "warning", "Данные выхода никто не получает. Проверьте связь или отметьте блок как выход процесса.", out, None, &[]);
                }
            }
        }
    }
    for cycle in check.graph.cycles() {
        check.add("cycle", "warning", "Данные возвращаются к исходному блоку. Проверьте начальное значение и условие выхода из цикла.", cycle[0], None, &cycle);
    }
    check.issues.sort_by_key(|issue| {
        (
            issue["confirmed"] == true,
            match text(&issue["level"]) {
                "error" => 0,
                "warning" => 1,
                _ => 2,
            },
        )
    });
    Ok(json!({"issues":check.issues, "totals":totals}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn math() -> Value {
        serde_json::from_str(include_str!("../../examples/arithmetic-lineage.json")).unwrap()
    }

    fn issues(doc: &Value, kind: &str) -> Vec<Value> {
        list(&analyze(doc).unwrap()["issues"])
            .iter()
            .filter(|i| i["kind"] == kind)
            .cloned()
            .collect()
    }

    #[test]
    fn missing_e_reports_one_cause_and_result_f_not_hidden_ports() {
        let mut doc = math();
        doc["processes"][0]["nodes"][5]["collapsedInputs"] = json!(true);
        assert!(list(&analyze(&doc).unwrap()["issues"]).is_empty());
        doc["processes"][0]["edges"][5]["data"] = json!([]);
        let result = analyze(&doc).unwrap();
        assert_eq!(list(&result["issues"]).len(), 1);
        let gap = &result["issues"][0];
        assert_eq!(gap["kind"], "missingInput");
        assert_eq!(gap["nodeId"], "math-f");
        assert_eq!(gap["dataId"], "value-e");
        assert_eq!(
            gap["affected"],
            json!([{"processId":"math","nodeId":"math-f","dataId":"value-f"}])
        );
        doc["diagnosticExceptions"] = json!([{"id":gap["id"], "reason":"  "}]);
        assert_eq!(issues(&doc, "missingInput")[0]["confirmed"], false);
        doc["diagnosticExceptions"][0]["reason"] = json!("Вводит проверяющий");
        assert_eq!(issues(&doc, "missingInput")[0]["confirmed"], true);
        doc["processes"][0]["nodes"][5]["externalInputs"] =
            json!([{"dataId":"value-e","supplier":"Реестр"}]);
        assert!(issues(&doc, "missingInput").is_empty());
        doc["processes"][0]["edges"][5]["data"] = json!(["value-e"]);
        assert_eq!(issues(&doc, "ambiguousSource").len(), 1);
    }

    #[test]
    fn defaults_explicit_outputs_and_constants_have_distinct_semantics() {
        let mut doc = math();
        doc["processes"][0]["nodes"][5]
            .as_object_mut()
            .unwrap()
            .remove("rules");
        assert_eq!(issues(&doc, "implicitRule").len(), 1);
        doc["processes"][0]["nodes"][5]["rules"] = json!([]);
        assert_eq!(issues(&doc, "missingRule")[0]["dataId"], "value-f");
        doc["processes"][0]["nodes"][5]["constants"] = json!(["value-f"]);
        doc["processes"][0]["edges"][5]["data"] = json!([]);
        assert!(issues(&doc, "missingRule").is_empty());
        assert_eq!(issues(&doc, "missingInput")[0]["affected"], json!([]));
        assert_eq!(analyze(&doc).unwrap()["totals"]["constant"], 1);
    }

    #[test]
    fn old_bpmn_sequence_flow_and_condition_are_not_providers() {
        let mut doc = math();
        doc["processes"][0]["nodes"][4]["bpmnElement"] = json!("task");
        let edge = &mut doc["processes"][0]["edges"][5];
        edge["sourceId"] = json!("Flow_A");
        edge["data"] = json!([]);
        assert_eq!(issues(&doc, "controlOnly").len(), 1);
        assert!(issues(&doc, "emptyEdge").is_empty());
        assert_eq!(issues(&doc, "missingInput").len(), 1);
        doc["processes"][0]["edges"][5]["condition"] = json!("e > 0");
        let condition = &issues(&doc, "condition")[0];
        assert_eq!(condition["level"], "info");
        assert_eq!(condition["message"], "e > 0");
        assert_eq!(condition["affected"], json!([]));
    }

    #[test]
    fn matched_rule_limits_impact_and_carries_it_over_process_boundaries() {
        let mut doc: Value =
            serde_json::from_str(include_str!("../../examples/receivables-aging.json")).unwrap();
        let first = &mut doc["processes"][0];
        first["edges"][0]["data"] = json!([]);
        let missing = issues(&doc, "missingInput");
        assert_eq!(missing.len(), 1);
        assert!(list(&missing[0]["affected"])
            .iter()
            .any(|r| r["dataId"] == "ar-data-net"));
        let mut doc = math();
        doc["processes"][0]["nodes"][5]["rules"] = json!([{"input":"value-d","output":"value-f"}]);
        doc["processes"][0]["edges"][5]["data"] = json!([]);
        assert_eq!(issues(&doc, "missingInput")[0]["affected"], json!([]));
    }

    #[test]
    fn construction_model_has_ten_default_rules_and_two_conditions() {
        let mut doc: Value =
            serde_json::from_str(include_str!("../../examples/construction-finance.json")).unwrap();
        let defaults = issues(&doc, "implicitRule");
        assert_eq!(defaults.len(), 10);
        assert_eq!(issues(&doc, "condition").len(), 2);
        let first = &defaults[0];
        doc["diagnosticExceptions"] =
            json!([{"id":first["id"], "reason":"Оба показателя участвуют в расчёте"}]);
        assert_eq!(issues(&doc, "implicitRule")[0]["confirmed"], false);
        assert_eq!(
            issues(&doc, "implicitRule")
                .iter()
                .filter(|i| i["confirmed"] == true)
                .count(),
            1
        );
        let other = doc["datasets"][doc["datasets"].as_array().unwrap().len() - 1]["id"].clone();
        let node = doc["processes"][0]["nodes"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|n| n["id"] == first["nodeId"])
            .unwrap();
        node["inputs"].as_array_mut().unwrap().push(other);
        assert!(issues(&doc, "implicitRule")
            .iter()
            .all(|i| i["confirmed"] == false));
    }

    #[test]
    fn one_signal_per_cycle_only_if_the_data_can_return() {
        let mut doc = math();
        let proc = &mut doc["processes"][0];
        proc["nodes"][1]["inputs"] = json!(["value-a", "value-f"]);
        let mut edge = proc["edges"][0].clone();
        edge["id"] = json!("loop");
        edge["from"] = json!("math-f");
        edge["data"] = json!(["value-f"]);
        proc["edges"].as_array_mut().unwrap().push(edge);
        assert!(issues(&doc, "cycle").is_empty());
        doc["processes"][0]["nodes"][1]["rules"]
            .as_array_mut()
            .unwrap()
            .push(json!({"input":"value-f","output":"value-b"}));
        assert_eq!(issues(&doc, "cycle").len(), 1);
    }
}
