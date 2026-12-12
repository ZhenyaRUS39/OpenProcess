//! Read-only comparison of two sets of explicit calculation rules. Never parse
//! expressions from names, narrative descriptions, or imported cell formulas.
use crate::model;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};

type Checked<T> = Result<T, String>;

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().map_or(&[], Vec::as_slice)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

fn has(node: &Value, side: &str, id: &str) -> bool {
    list(node, side).iter().any(|v| v == id)
}

fn external(node: &Value, id: &str) -> bool {
    list(node, "externalInputs")
        .iter()
        .any(|v| v["dataId"] == id)
}

fn depends(node: &Value, input: &str, output: &str) -> bool {
    has(node, "inputs", input)
        && has(node, "outputs", output)
        && !has(node, "constants", output)
        && (node.get("rules").is_none()
            || list(node, "rules")
                .iter()
                .any(|r| r["input"] == input && r["output"] == output))
}

struct Model<'a> {
    nodes: HashMap<&'a str, &'a Value>,
    producers: HashMap<&'a str, Vec<&'a Value>>,
    inbound: HashMap<(&'a str, &'a str), Vec<&'a str>>,
    datasets: &'a [Value],
}

impl<'a> Model<'a> {
    fn new(project: &'a Value) -> Self {
        let mut model = Self {
            nodes: HashMap::new(),
            producers: HashMap::new(),
            inbound: HashMap::new(),
            datasets: list(project, "datasets"),
        };
        for process in list(project, "processes") {
            for node in list(process, "nodes") {
                model.nodes.insert(text(node, "id"), node);
                for output in list(node, "outputs").iter().filter_map(Value::as_str) {
                    model.producers.entry(output).or_default().push(node);
                }
            }
            for edge in list(process, "edges") {
                model.route(edge, "from", "to");
            }
        }
        for link in list(project, "links") {
            model.route(link, "fromNode", "toNode");
        }
        model
    }

    fn route(&mut self, edge: &'a Value, from: &str, to: &str) {
        if edge["controlOnly"] == true || edge[from].is_null() || edge[to].is_null() {
            return;
        }
        for item in list(edge, "data") {
            self.inbound
                .entry((text(edge, to), item.as_str().unwrap_or("")))
                .or_default()
                .push(text(edge, from));
        }
    }

    // A single rule owns a dataset. A relay may forward the same identifier
    // through a process boundary, but a different producer cannot stand in for it.
    fn supplied(&self, source: &str, target: &str, data: &str) -> bool {
        let mut pending = vec![target];
        let mut seen = HashSet::new();
        while let Some(id) = pending.pop() {
            if !seen.insert(id) {
                continue;
            }
            if id == source && external(self.nodes[id], data) {
                return true;
            }
            for &from in self.inbound.get(&(id, data)).into_iter().flatten() {
                if from == source {
                    return true;
                }
                if depends(self.nodes[from], data, data) {
                    pending.push(from);
                }
            }
        }
        false
    }
}

#[derive(Default)]
struct Output {
    value: f64,
    rows: Option<Vec<Value>>,
}

// The editor uses ordinary decimal amounts. Limit accumulated binary noise at
// each operation without implying the accuracy of an accounting ledger.
fn number(n: f64) -> Checked<f64> {
    if !n.is_finite() || n.abs() > 9_007_199_254_740_991. {
        return Err("Результат за пределами допустимого диапазона.".into());
    }
    Ok(if n.abs() < 1e6 {
        (n * 1e9).round() / 1e9
    } else {
        n
    })
}

fn read(v: &Value) -> Checked<f64> {
    number(v.as_f64().ok_or("Укажите число.")?)
}

fn total(rows: Vec<Value>) -> Checked<Output> {
    let value = rows
        .iter()
        .filter(|r| r["included"] == true)
        .map(|r| r["value"].as_f64().unwrap_or(0.))
        .sum();
    Ok(Output {
        value: number(value)?,
        rows: Some(rows),
    })
}

fn records(calc: &Value) -> Checked<Output> {
    let items = calc["rows"].as_array().ok_or("Нужен список записей.")?;
    if items.is_empty() || items.len() > 5000 {
        return Err("Реестр должен содержать от 1 до 5000 строк.".into());
    }
    let mut rows = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        let key = text(item, "key").trim();
        let source = text(item, "source");
        let reason = text(item, "reason").trim();
        let included = item["included"] != false;
        if key.is_empty()
            || key.len() > 512
            || source.len() > 512
            || reason.len() > 512
            || item.get("included").is_some_and(|v| !v.is_boolean())
        {
            return Err(format!("Проверьте ключ или описание строки {}.", i + 1));
        }
        if !included && reason.is_empty() {
            return Err(format!("Укажите причину исключения строки {}.", i + 1));
        }
        rows.push(json!({"key":key, "value":read(&item["value"])?,
            "source":source, "line":i+1, "included":included, "reason":reason}));
    }
    total(rows)
}

fn exclude(row: &mut Value, reason: &str) {
    row["included"] = json!(false);
    row["reason"] = json!(reason);
}

fn table_rule(op: &str, calc: &Value, tables: &[&[Value]]) -> Checked<Output> {
    let first = *tables.first().ok_or("Укажите исходный реестр.")?;
    let mut rows = first.to_vec();
    match (op, tables.len()) {
        ("dedup", 1 | 2) | ("duplicates", 1) => {
            let mut seen = HashMap::new();
            let flagged: HashSet<_> = tables
                .get(1)
                .into_iter()
                .flat_map(|t| t.iter())
                .filter(|r| r["included"] == true)
                .map(|r| text(r, "key"))
                .collect();
            for row in &mut rows {
                if row["included"] == false {
                    continue;
                }
                let key = text(row, "key").to_owned();
                let value = read(&row["value"])?;
                if let Some(&(ref line, amount)) = seen.get(&key) {
                    if amount != value {
                        return Err(format!(
                            "Ключ «{key}» повторяется с другой суммой. Нужна сверка."
                        ));
                    }
                    let reason = format!("Повтор строки {line} по ключу");
                    if op == "dedup" && calc["deduplicate"] != false {
                        if tables.len() == 2 && !flagged.contains(key.as_str()) {
                            return Err(format!("Повтор «{key}» не подтверждён вторым реестром."));
                        }
                        exclude(row, &reason);
                    } else {
                        row["reason"] = json!(reason);
                    }
                } else {
                    seen.insert(key, (row["line"].clone(), value));
                    if op == "duplicates" {
                        exclude(row, "Первое вхождение");
                    }
                }
            }
        }
        ("filter", 1) => {
            let min = read(&calc["threshold"])?;
            for row in &mut rows {
                if row["included"] == true && read(&row["value"])? < min {
                    exclude(row, &format!("Сумма меньше порога {min}"));
                }
            }
        }
        ("join", 2) => {
            let mut keys = HashMap::new();
            let strict = calc["verifyAmount"] == true;
            for row in tables[1].iter().filter(|r| r["included"] == true) {
                let key = text(row, "key");
                if keys.insert(key, &row["value"]).is_some() && strict {
                    return Err(format!("В контрольном реестре ключ «{key}» не уникален."));
                }
            }
            for row in &mut rows {
                if row["included"] != true {
                    continue;
                }
                let key = text(row, "key");
                if strict && keys.get(key).copied() != Some(&row["value"]) {
                    return Err(format!(
                        "Ключ или сумма «{key}» не подтверждены. Нужна сверка."
                    ));
                }
                if !keys.contains_key(key) {
                    exclude(row, "Нет ключа во втором реестре");
                }
            }
        }
        ("merge", 2..) => {
            for table in &tables[1..] {
                if rows.len() + table.len() > 5000 {
                    return Err("Больше 5000 строк в объединении.".into());
                }
                rows.extend_from_slice(table);
            }
        }
        ("group", 1) => {
            let parts = match calc.get("groupParts") {
                None => 0,
                Some(v) => v
                    .as_u64()
                    .filter(|n| *n <= 512)
                    .ok_or("Укажите целое число частей ключа от 0 до 512.")?
                    as usize,
            };
            let mut groups: Vec<Value> = Vec::new();
            let mut indexes = HashMap::new();
            for row in &rows {
                if row["included"] == false {
                    continue;
                }
                let mut key = text(row, "key").to_owned();
                if parts != 0 {
                    key = key
                        .split('/')
                        .take(parts)
                        .map(str::trim)
                        .collect::<Vec<_>>()
                        .join(" / ");
                }
                let i = *indexes.entry(key.clone()).or_insert_with(|| {
                    groups.push(json!({"key":key, "line":groups.len()+1, "included":true, "value":0, "lines":[]}));
                    groups.len()-1
                });
                groups[i]["value"] =
                    json!(number(read(&groups[i]["value"])? + read(&row["value"])?)?);
                groups[i]["lines"]
                    .as_array_mut()
                    .unwrap()
                    .push(row["line"].clone());
            }
            rows = groups;
        }
        _ => return Err("Проверьте число реестров для этой операции.".into()),
    }
    total(rows)
}

struct Plan<'a> {
    rules: HashMap<&'a str, &'a Value>,
    next: HashMap<&'a str, Vec<&'a str>>,
    order: Vec<&'a str>,
    outputs: HashMap<&'a str, Checked<Output>>,
}

impl<'a> Plan<'a> {
    fn run(model: &Model<'a>, overrides: &[&'a Value]) -> Checked<Self> {
        let mut plan = Self {
            rules: model
                .datasets
                .iter()
                .map(|d| (text(d, "id"), &d["calc"]))
                .collect(),
            next: HashMap::new(),
            order: Vec::new(),
            outputs: HashMap::new(),
        };
        for change in overrides {
            let id = text(change, "dataId");
            let rule = plan
                .rules
                .get_mut(id)
                .ok_or("Набор данных отсутствует в проекте.")?;
            *rule = &change["calc"];
        }
        // Kahn's algorithm also stops cycles without recursive calls.
        let mut queue = VecDeque::new();
        let mut remaining = HashMap::new();
        for d in model.datasets {
            let id = text(d, "id");
            let rule = plan.rules[id];
            let mut inputs: HashSet<_> = list(rule, "args")
                .iter()
                .chain(list(rule, "refs"))
                .filter_map(Value::as_str)
                .collect();
            // An older project can describe dependencies without a calculation.
            // Carry the impact marker through those outputs, never a made-up value.
            if matches!(text(rule, "op"), "manual" | "") {
                for &n in model.producers.get(id).into_iter().flatten() {
                    if rule["nodeId"].is_string() && n["id"] != rule["nodeId"] {
                        continue;
                    }
                    inputs.extend(
                        list(n, "inputs")
                            .iter()
                            .filter_map(Value::as_str)
                            .filter(|&input| input != id && depends(n, input, id)),
                    );
                }
            }
            if inputs.len() > 128 {
                return Err("У правила больше 128 входов.".into());
            }
            inputs.retain(|x| plan.rules.contains_key(*x));
            if inputs.is_empty() {
                queue.push_back(id);
            }
            remaining.insert(id, inputs.len());
            for input in inputs {
                plan.next.entry(input).or_default().push(id);
            }
        }
        let mut rows = 0;
        while let Some(id) = queue.pop_front() {
            let output = plan.evaluate(model, id);
            if let Ok(Output {
                rows: Some(ref table),
                ..
            }) = output
            {
                rows += table.len();
                if rows > 25000 {
                    return Err("Промежуточные реестры превышают 25 000 строк.".into());
                }
            }
            plan.outputs.insert(id, output);
            plan.order.push(id);
            for &target in plan.next.get(id).into_iter().flatten() {
                let pending = remaining.get_mut(target).unwrap();
                *pending -= 1;
                if *pending == 0 {
                    queue.push_back(target);
                }
            }
        }
        for d in model.datasets {
            let id = text(d, "id");
            if remaining[id] > 0 {
                plan.order.push(id);
                plan.outputs
                    .insert(id, Err("Цикл в правилах или зависимость от цикла.".into()));
            }
        }
        Ok(plan)
    }

    fn evaluate(&self, model: &Model, id: &str) -> Checked<Output> {
        let calc = self.rules[id];
        let op = text(calc, "op");
        if op.is_empty() {
            return Err("Не задано правило расчёта.".into());
        }
        let owner = text(calc, "nodeId");
        let node = model.nodes.get(owner).ok_or("Не найден блок правила.")?;
        let source = matches!(op, "source" | "records");
        let is_external = source && external(node, id);
        if !is_external && !has(node, "outputs", id) {
            return Err("Данные отсутствуют на выходе выбранного блока.".into());
        }
        if op == "manual" {
            return Err("Ручной шаг. Нужен результат специалиста.".into());
        }
        if source && !is_external && !list(node, "inputs").is_empty() && !has(node, "constants", id)
        {
            return Err("Укажите источник без входов, внешний ввод или независимый выход.".into());
        }
        let args = list(calc, "args");
        let refs = list(calc, "refs");
        if ["args", "refs"]
            .iter()
            .any(|key| calc.get(*key).is_some_and(|v| !v.is_array()))
            || calc.get("deduplicate").is_some_and(|v| !v.is_boolean())
            || calc.get("verifyAmount").is_some_and(|v| !v.is_boolean())
        {
            return Err("Проверьте формат правила.".into());
        }
        if args.len() + refs.len() > 128 || (source && (!args.is_empty() || !refs.is_empty())) {
            return Err("Проверьте количество аргументов.".into());
        }
        if op == "records" {
            return records(calc);
        }
        if op == "source" {
            return Ok(Output {
                value: read(&calc["value"])?,
                rows: None,
            });
        }
        if has(node, "constants", id) {
            return Err("Для независимого выхода задайте исходное значение.".into());
        }
        let table = matches!(
            op,
            "filter" | "join" | "dedup" | "duplicates" | "merge" | "group"
        );
        let mut used = HashSet::new();
        let mut values = Vec::new();
        let mut tables = Vec::new();
        for (index, arg) in args.iter().chain(refs).enumerate() {
            let reference = index >= args.len();
            if let Some(input) = arg.as_str() {
                used.insert(input);
                if !depends(node, input, id) {
                    return Err(format!(
                        "Для «{input}» нет связи с выходом в правилах блока."
                    ));
                }
                let producer = self.rules.get(input).ok_or("Неизвестный набор данных.")?;
                if !self.outputs.get(input).is_some_and(Result::is_ok) {
                    return Err(format!("Сначала определите результат «{input}»."));
                }
                if !model.supplied(text(producer, "nodeId"), owner, input) {
                    return Err(format!("Нет пути от источника «{input}» к этому входу."));
                }
                let result = self.outputs[input].as_ref().unwrap();
                if !reference {
                    if table {
                        tables.push(
                            result
                                .rows
                                .as_deref()
                                .ok_or("Для этой операции требуется реестр.")?,
                        );
                    } else {
                        values.push(result.value);
                    }
                }
            } else if !reference && !table {
                values.push(read(arg)?);
            } else {
                return Err("Укажите входные данные.".into());
            }
        }
        for input in list(node, "inputs").iter().filter_map(Value::as_str) {
            if depends(node, input, id) && !used.contains(input) {
                return Err(format!(
                    "Укажите роль входа «{input}» или измените связи в блоке."
                ));
            }
        }
        if table {
            return table_rule(op, calc, &tables);
        }
        let result = match (op, values.as_slice()) {
            ("sum", [_, ..]) => values.iter().sum(),
            ("multiply", [_, _, ..]) => values.iter().product(),
            ("subtract", [a, b]) => a - b,
            ("shortfall", [a, b]) => (a - b).max(0.),
            ("divide", [_, b]) if *b == 0. => return Err("Деление на ноль.".into()),
            ("divide", [a, b]) => a / b,
            _ => return Err("Неизвестная операция или неверное число аргументов.".into()),
        };
        Ok(Output {
            value: number(result)?,
            rows: None,
        })
    }
}

// Map labels only need scalar results. Do not send the underlying records a second time.
pub fn readings(project: &Value) -> Checked<Value> {
    let model = Model::new(project);
    let plan = Plan::run(&model, &[])?;
    let mut values = Vec::new();
    for &id in &plan.order {
        let result = plan.outputs[id].as_ref();
        let rule = plan.rules[id];
        if let Some(owner) = rule["nodeId"].as_str() {
            values.push(json!({"dataId":id,"nodeId":owner,"value":result.ok().map(|r|r.value),"error":result.err()}));
        }
    }
    Ok(Value::Array(values))
}

pub fn calculate(data: &Value) -> Checked<Value> {
    let project = &data["project"];
    model::validate(project)?;
    let model = Model::new(project);
    let overrides = list(data, "overrides").iter().collect::<Vec<_>>();
    if data.get("overrides").is_some() && !data["overrides"].is_array() {
        return Err("Ожидается список изменений.".into());
    }
    let mut affected = HashSet::new();
    let mut queue = VecDeque::new();
    for change in &overrides {
        let id = text(change, "dataId");
        if change.get("calc").is_none()
            || (!change["calc"].is_object() && !change["calc"].is_null())
            || !affected.insert(id)
        {
            return Err("Некорректное или повторяющееся изменение правила.".into());
        }
        queue.push_back(id);
    }
    let original = Plan::run(&model, &[])?;
    let draft = Plan::run(&model, &overrides)?;
    while let Some(id) = queue.pop_front() {
        for plan in [&original, &draft] {
            for &next in plan.next.get(id).into_iter().flatten() {
                if affected.insert(next) {
                    queue.push_back(next);
                }
            }
        }
    }
    let mut steps = Vec::new();
    for &id in &draft.order {
        let old = original.outputs[id].as_ref();
        let new = draft.outputs[id].as_ref();
        let before = old.ok().map(|result| result.value);
        let after = new.ok().map(|result| result.value);
        let delta = before.zip(after).and_then(|(a, b)| number(b - a).ok());
        let before_rows = old.ok().and_then(|r| r.rows.as_ref());
        let rows = new.ok().and_then(|r| r.rows.as_ref());
        let rule = draft.rules[id];
        steps.push(json!({
            "dataId":id, "nodeId":rule["nodeId"], "op":rule["op"],
            "before":before, "after":after, "delta":delta,
            "changed":before != after || before_rows != rows, "affected":affected.contains(id),
            "beforeError":old.err(), "error":new.err(), "rows":rows,
            "beforeRows":if before_rows != rows {before_rows} else {None}
        }));
    }
    Ok(json!({"steps":steps}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn math() -> Value {
        serde_json::from_str(include_str!("../../examples/arithmetic-lineage.json")).unwrap()
    }
    fn step<'a>(report: &'a Value, id: &str) -> &'a Value {
        list(report, "steps")
            .iter()
            .find(|s| s["dataId"] == id)
            .unwrap()
    }

    #[test]
    fn two_branches_merge_without_reading_the_label_or_mutating_the_project() {
        let mut project = math();
        project["datasets"][0]["name"] = json!("a = 999");
        let request = json!({"project":project,"overrides":[{"dataId":"value-a","calc":{"nodeId":"math-a","op":"source","value":6}}]});
        let report = calculate(&request).unwrap();
        for (id, before, after) in [
            ("value-d", 20., 22.),
            ("value-e", 6., 7.),
            ("value-f", 26., 29.),
        ] {
            assert_eq!(step(&report, id)["before"], before);
            assert_eq!(step(&report, id)["after"], after);
            assert_eq!(step(&report, id)["affected"], true);
        }
        assert_eq!(request["project"]["datasets"][0]["calc"]["value"], 5);
    }

    #[test]
    fn duplicate_changes_shortfall_but_the_forecast_is_stable() {
        let project: Value =
            serde_json::from_str(include_str!("../../examples/construction-finance.json")).unwrap();
        let mut rule = list(&project, "datasets")
            .iter()
            .find(|d| d["id"] == "fin-cleared")
            .unwrap()["calc"]
            .clone();
        rule["deduplicate"] = json!(false);
        let report = calculate(
            &json!({"project":project,"overrides":[{"dataId":"fin-cleared","calc":rule}]}),
        )
        .unwrap();
        for s in list(&report, "steps") {
            if s["op"] != "manual" {
                assert!(s["error"].is_null(), "{s}");
            }
        }
        for (id, before, after) in [
            ("fin-period", 12., 13.2),
            ("fin-actual", 60., 61.2),
            ("fin-due", 10., 11.2),
            ("fin-short", 3., 4.2),
            ("fin-balance", 40., 38.8),
            ("fin-forecast", 131., 131.),
        ] {
            assert_eq!(step(&report, id)["before"], before);
            assert_eq!(step(&report, id)["after"], after);
            assert_eq!(step(&report, id)["affected"], true);
        }
        assert_eq!(
            step(&report, "fin-cleared")["beforeRows"][2]["included"],
            false
        );
        assert_eq!(step(&report, "fin-cleared")["rows"][2]["included"], true);
        assert_eq!(step(&report, "fin-forecast")["changed"], false);
        assert!(step(&report, "fin-decision")["after"].is_null());
    }

    #[test]
    fn missing_carrier_manual_and_invalid_operations_block_only_dependent_values() {
        let mut project = math();
        project["processes"][0]["edges"][5]["data"] = json!([]);
        let report = calculate(&json!({"project":project})).unwrap();
        assert!(text(step(&report, "value-f"), "error").contains("Нет пути"));
        for (op, args) in [
            ("manual", json!([])),
            ("divide", json!(["value-b", 0])),
            ("sum", json!(["value-e"])),
            ("eval", json!(["value-b"])),
        ] {
            let report=calculate(&json!({"project":math(),"overrides":[{"dataId":"value-e","calc":{"nodeId":"math-e","op":op,"args":args}}]})).unwrap();
            assert_eq!(step(&report, "value-d")["after"], 20.);
            assert!(step(&report, "value-e")["after"].is_null());
            assert!(step(&report, "value-f")["after"].is_null());
        }
    }

    #[test]
    fn records_are_deduplicated_by_key_and_never_by_amount() {
        let table=records(&json!({"rows":[{"key":"a","value":2},{"key":"b","value":2},{"key":"a","value":2},{"key":"c","value":1}]})).unwrap();
        let rows = table.rows.unwrap();
        assert_eq!(table_rule("dedup", &json!({}), &[&rows]).unwrap().value, 5.);
        assert_eq!(
            table_rule("filter", &json!({"threshold":2}), &[&rows])
                .unwrap()
                .value,
            6.
        );
        let mut conflicting = rows;
        conflicting[2]["value"] = json!(3);
        assert!(table_rule("dedup", &json!({}), &[&conflicting]).is_err());
        assert!(table_rule(
            "join",
            &json!({"verifyAmount":true}),
            &[&conflicting, &conflicting[..2]]
        )
        .is_err());
    }

    #[test]
    fn older_descriptions_mark_affected_outputs_without_inventing_values() {
        let mut project = math();
        for d in project["datasets"].as_array_mut().unwrap() {
            d.as_object_mut().unwrap().remove("calc");
        }
        let report = calculate(&json!({"project":project,"overrides":[
            {"dataId":"value-a","calc":{"nodeId":"math-a","op":"source","value":6}}
        ]}))
        .unwrap();
        assert_eq!(step(&report, "value-f")["affected"], true);
        assert!(step(&report, "value-f")["after"].is_null());
        assert!(text(step(&report, "value-b"), "error").contains("Не задано"));
    }

    #[test]
    fn external_input_requires_an_explicit_supplier_and_a_suitable_node() {
        let mut project = math();
        project["processes"][0]["edges"][0]["data"] = json!([]);
        let change = json!({"dataId":"value-a","calc":{"nodeId":"math-b","op":"source","value":6}});
        let report = calculate(&json!({"project":project,"overrides":[change]})).unwrap();
        assert!(step(&report, "value-f")["after"].is_null());
        project["processes"][0]["nodes"][1]["externalInputs"] =
            json!([{"dataId":"value-a","supplier":"Файл"}]);
        let report = calculate(&json!({"project":project,"overrides":[change]})).unwrap();
        assert_eq!(step(&report, "value-f")["after"], 29.);
    }
}
