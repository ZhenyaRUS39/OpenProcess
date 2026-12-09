use crate::model;
use roxmltree::{Document, Node, NodeId, ParsingOptions};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};

const MODEL: &str = "http://www.omg.org/spec/BPMN/20100524/MODEL";
const BPMNDI: &str = "http://www.omg.org/spec/BPMN/20100524/DI";
const DC: &str = "http://www.omg.org/spec/DD/20100524/DC";
const MAX_XML: usize = 4 * 1024 * 1024;
type El<'a> = Node<'a, 'a>;

fn tag(n: El<'_>) -> &str {
    n.tag_name().name()
}
fn source(n: El<'_>) -> &str {
    n.attribute("id").unwrap_or("")
}
fn named(n: El<'_>) -> Option<&str> {
    n.attribute("name").map(str::trim).filter(|s| !s.is_empty())
}
fn children<'a>(n: El<'a>, name: &'static str) -> impl Iterator<Item = El<'a>> {
    n.children().filter(move |c| c.has_tag_name((MODEL, name)))
}
fn text(n: El<'_>) -> String {
    n.descendants()
        .filter(Node::is_text)
        .filter_map(|t| t.text())
        .collect::<String>()
        .trim()
        .to_owned()
}
fn docs(n: El<'_>) -> String {
    children(n, "documentation")
        .map(text)
        .collect::<Vec<_>>()
        .join("\n")
}
fn sub(n: El<'_>) -> bool {
    matches!(tag(n), "subProcess" | "transaction" | "adHocSubProcess")
}
fn id(prefix: &str, kind: &str, n: El<'_>) -> String {
    format!("{prefix}-{kind}-{}", n.id().get())
}

// References in imported documents resolve only within their own target namespace.
fn reference<'a>(context: El<'a>, raw: &'a str, target: Option<&str>) -> Option<&'a str> {
    let raw = raw.trim();
    if let Some((prefix, local)) = raw.split_once(':') {
        let uri = context.lookup_namespace_uri(Some(prefix))?;
        if Some(uri) != target {
            return None;
        }
        Some(local)
    } else if raw.is_empty() {
        None
    } else {
        Some(raw)
    }
}

fn has_doctype(xml: &str) -> bool {
    let mut rest = xml.trim_start_matches('\u{feff}').trim_start();
    loop {
        let end = if rest.starts_with("<?") {
            "?>"
        } else if rest.starts_with("<!--") {
            "-->"
        } else {
            return rest.starts_with("<!DOCTYPE");
        };
        let Some((_, after)) = rest.split_once(end) else {
            return false;
        };
        rest = after.trim_start();
    }
}

#[derive(Default)]
struct Warnings {
    messages: BTreeSet<String>,
    extra: usize,
}
impl Warnings {
    fn add(&mut self, msg: impl Into<String>) {
        let msg = msg.into();
        if self.messages.contains(&msg) {
            return;
        }
        if self.messages.len() < 60 {
            self.messages.insert(msg);
        } else {
            self.extra += 1;
        }
    }
    fn finish(self) -> Vec<String> {
        let mut out: Vec<_> = self.messages.into_iter().collect();
        if self.extra > 0 {
            out.push(format!("Дополнительных замечаний: {}.", self.extra));
        }
        out
    }
}

struct Importer<'a> {
    prefix: &'a str,
    target: Option<&'a str>,
    semantic: Vec<El<'a>>,
    ids: HashMap<&'a str, El<'a>>,
    positions: HashMap<&'a str, (f64, f64, f64, f64)>,
    pool_names: HashMap<NodeId, &'a str>,
    dataset_ids: HashMap<NodeId, String>,
    datasets: Vec<Value>,
    warnings: Warnings,
    remaining_bytes: usize,
}

impl<'a> Importer<'a> {
    fn read(root: El<'a>, prefix: &'a str) -> Result<Self, String> {
        let mut ctx = Self {
            prefix,
            target: root.attribute("targetNamespace"),
            semantic: vec![],
            ids: HashMap::new(),
            positions: HashMap::new(),
            pool_names: HashMap::new(),
            dataset_ids: HashMap::new(),
            datasets: vec![],
            warnings: Warnings::default(),
            remaining_bytes: MAX_XML,
        };
        let mut pending = vec![root];
        while let Some(n) = pending.pop() {
            ctx.semantic.push(n);
            if let Some(original) = n.attribute("id") {
                if original.trim().is_empty() || ctx.ids.insert(original, n).is_some() {
                    return Err(format!("Пустой или повторяющийся BPMN ID «{original}»."));
                }
            }
            if n.attributes().any(|a| {
                a.namespace()
                    .is_some_and(|ns| ns.contains("camunda") || ns.contains("zeebe"))
            }) {
                ctx.warnings
                    .add("Настройки движка Camunda или Zeebe не перенесены.");
            }
            if tag(n) == "extensionElements" {
                ctx.warnings.add("Расширения BPMN-движка пропущены.");
                continue;
            }
            pending.extend(
                n.children()
                    .rev()
                    .filter(|child| child.tag_name().namespace() == Some(MODEL)),
            );
        }
        for n in &ctx.semantic {
            if n.has_tag_name((MODEL, "participant")) {
                if let Some(p) = ctx.resolve(*n, n.attribute("processRef").unwrap_or("")) {
                    if let Some(name) = named(*n) {
                        ctx.pool_names.entry(p.id()).or_insert(name);
                    }
                } else {
                    ctx.warnings
                        .add("Пул без локального процесса не перенесён.");
                }
            }
            if tag(*n) == "messageFlow" {
                ctx.warnings
                    .add("Потоки сообщений между участниками не перенесены.");
            }
            if tag(*n) == "association" {
                ctx.warnings
                    .add("Графические ассоциации BPMN не перенесены.");
            }
            if tag(*n) == "import" {
                ctx.warnings.add("Внешние BPMN-документы не загружались.");
            }
            if matches!(
                tag(*n),
                "script"
                    | "multiInstanceLoopCharacteristics"
                    | "standardLoopCharacteristics"
                    | "timerEventDefinition"
                    | "condition"
                    | "resourceRole"
                    | "performer"
            ) {
                ctx.warnings.add(
                    "Исполнительные настройки, скрипты, расписания и повторения не перенесены.",
                );
            }
            if matches!(
                tag(*n),
                "choreography" | "conversation" | "conversationLink"
            ) {
                ctx.warnings
                    .add("Хореография и разговоры участников не перенесены.");
            }
        }
        for diagram in root
            .children()
            .filter(|n| n.has_tag_name((BPMNDI, "BPMNDiagram")))
        {
            for plane in diagram
                .children()
                .filter(|n| n.has_tag_name((BPMNDI, "BPMNPlane")))
            {
                for shape in plane
                    .children()
                    .filter(|n| n.has_tag_name((BPMNDI, "BPMNShape")))
                {
                    let Some(raw) = shape
                        .attribute("bpmnElement")
                        .and_then(|r| reference(shape, r, ctx.target))
                    else {
                        continue;
                    };
                    let bounds = shape.children().find(|n| n.has_tag_name((DC, "Bounds")));
                    let num = |k| {
                        bounds?
                            .attribute(k)?
                            .parse::<f64>()
                            .ok()
                            .filter(|f| f.is_finite() && f.abs() <= 1e9)
                    };
                    match (num("x"), num("y"), num("width"), num("height")) {
                        (Some(x), Some(y), Some(w), Some(h)) if w > 0. && h > 0. => {
                            ctx.positions.entry(raw).or_insert((x, y, w, h));
                        }
                        _ => ctx
                            .warnings
                            .add("Некорректные координаты BPMN DI заменены авторасстановкой."),
                    }
                }
                if plane
                    .children()
                    .any(|n| n.has_tag_name((BPMNDI, "BPMNEdge")))
                {
                    ctx.warnings
                        .add("Маршруты стрелок пересчитаны по положениям блоков.");
                }
            }
        }
        Ok(ctx)
    }

    fn resolve(&self, context: El<'a>, raw: &'a str) -> Option<El<'a>> {
        self.ids.get(reference(context, raw, self.target)?).copied()
    }

    fn collect_data(&mut self) -> Result<(), String> {
        // A visual reference and its underlying data object share one catalogue entry.
        let mut by_object: HashMap<NodeId, usize> = HashMap::new();
        for &n in &self.semantic {
            let base = match tag(n) {
                "dataObject" | "dataStore" => n,
                "dataObjectReference" | "dataStoreReference" => {
                    let (attr, expected) = if tag(n) == "dataObjectReference" {
                        ("dataObjectRef", "dataObject")
                    } else {
                        ("dataStoreRef", "dataStore")
                    };
                    let resolved = n
                        .attribute(attr)
                        .and_then(|r| self.resolve(n, r))
                        .filter(|v| tag(*v) == expected);
                    if resolved.is_none() && n.attribute(attr).is_some() {
                        self.warnings.add(
                            "Некоторые ссылки на внешние данные перенесены как отдельные наборы.",
                        );
                    }
                    resolved.unwrap_or(n)
                }
                _ => continue,
            };
            let idx=*by_object.entry(base.id()).or_insert_with(|| {
                let name=named(base).or_else(||named(n)).unwrap_or_else(|| if source(base).is_empty() {"Данные"}else{source(base)});
                self.datasets.push(json!({"id":id(self.prefix,"data",base),"sourceId":source(base),"name":name,"color":"#588ab2"}));
                self.datasets.len()-1
            });
            if named(base).is_none()
                && named(n).is_some()
                && self.datasets[idx]["name"] == source(base)
            {
                self.datasets[idx]["name"] = json!(named(n));
            }
            let key = self.datasets[idx]["id"].as_str().unwrap().to_owned();
            self.dataset_ids.insert(base.id(), key.clone());
            self.dataset_ids.insert(n.id(), key);
        }
        for d in &self.datasets {
            charge(&mut self.remaining_bytes, d)?;
        }
        Ok(())
    }

    fn node_type(&mut self, n: El<'a>) -> Option<(&'static str, &'static str)> {
        let kind = match tag(n) {
            "startEvent" => "input",
            "endEvent" => "output",
            _ => "step",
        };
        let notation = match tag(n) {
            "task" | "userTask" | "serviceTask" | "scriptTask" | "sendTask" | "receiveTask"
            | "manualTask" | "businessRuleTask" => "task",
            "subProcess" => "subprocess",
            "transaction" | "adHocSubProcess" | "callActivity" => {
                self.warnings.add(format!(
                    "Элемент {} показан как подпроцесс без исполнительной семантики.",
                    tag(n)
                ));
                "subprocess"
            }
            "exclusiveGateway" => "exclusive",
            "inclusiveGateway" => "inclusive",
            "parallelGateway" => "parallel",
            "eventBasedGateway" => "eventBased",
            "complexGateway" => {
                self.warnings
                    .add("Комплексный шлюз показан как включающий.");
                "inclusive"
            }
            "startEvent"
            | "endEvent"
            | "intermediateCatchEvent"
            | "intermediateThrowEvent"
            | "boundaryEvent" => {
                if tag(n) == "boundaryEvent" {
                    self.warnings.add("Граничные события показаны отдельными фигурами без привязки к границе задачи.");
                }
                let mut notation = match tag(n) {
                    "startEvent" => "start",
                    "endEvent" => "end",
                    _ => "intermediate",
                };
                let mut seen = 0;
                for child in n
                    .children()
                    .filter(|c| c.tag_name().namespace() == Some(MODEL))
                {
                    let def = if tag(child) == "eventDefinitionRef" {
                        child.text().and_then(|t| self.resolve(child, t))
                    } else if tag(child).ends_with("EventDefinition") {
                        Some(child)
                    } else {
                        continue;
                    };
                    seen += 1;
                    match def.map(tag) {
                        Some("timerEventDefinition") => notation = "timer",
                        Some("messageEventDefinition") => notation = "message",
                        Some(other) => self.warnings.add(format!(
                            "Тип события {other} показан общей фигурой события."
                        )),
                        None => self
                            .warnings
                            .add("Не удалось разрешить ссылку на определение события."),
                    }
                }
                if seen > 1 {
                    self.warnings
                        .add("Составные события показаны одной фигурой.");
                }
                notation
            }
            _ => return None,
        };
        Some((kind, notation))
    }

    fn interface(
        &mut self,
        n: El<'a>,
        association: &'static str,
        side: &'static str,
    ) -> Vec<String> {
        let mut ids = Vec::new();
        let mut seen = HashSet::new();
        for a in children(n, association) {
            let mut found = false;
            for r in children(a, side) {
                let key = r
                    .text()
                    .and_then(|t| self.resolve(r, t))
                    .and_then(|el| self.dataset_ids.get(&el.id()));
                if let Some(k) = key {
                    found = true;
                    if seen.insert(k.as_str()) {
                        ids.push(k.clone());
                    }
                } else {
                    self.warnings
                        .add("Часть ассоциаций данных не связана с локальными объектами каталога.");
                }
            }
            if !found {
                self.warnings
                    .add("Ассоциация данных без локального объекта данных пропущена.");
            }
            if children(a, "transformation").next().is_some()
                || children(a, "assignment").next().is_some()
            {
                self.warnings
                    .add("Выражения в ассоциациях данных не перенесены.");
            }
        }
        ids
    }

    fn process(&mut self, scope: El<'a>) -> Result<Value, String> {
        let title = named(scope)
            .or_else(|| self.pool_names.get(&scope.id()).copied())
            .unwrap_or_else(|| {
                if source(scope).is_empty() {
                    "Процесс"
                } else {
                    source(scope)
                }
            });
        let mut p = json!({"id":id(self.prefix,"process",scope),"sourceId":source(scope),"name":title,"description":docs(scope),
            "nodes":[],"sections":[],"edges":[],"notes":[]});
        if let Some(pool) = self.pool_names.get(&scope.id()) {
            p["participantName"] = json!(pool);
        }
        charge(&mut self.remaining_bytes, &p)?;
        let mut sections = Vec::new();
        let mut members = HashMap::new();
        let mut lanes: VecDeque<_> = children(scope, "laneSet")
            .flat_map(|s| children(s, "lane"))
            .collect();
        while let Some(lane) = lanes.pop_front() {
            let key = id(self.prefix, "section", lane);
            sections.push(json!({"id":key,"name":named(lane).unwrap_or("Дорожка"),"sourceId":source(lane),"color":"#8d86ae"}));
            charge(&mut self.remaining_bytes, sections.last().unwrap())?;
            for item in children(lane, "flowNodeRef") {
                if let Some(n) = item.text().and_then(|t| self.resolve(item, t)) {
                    members.insert(n.id(), key.clone());
                } else {
                    self.warnings
                        .add("В дорожке обнаружена ссылка на неизвестный блок.");
                }
            }
            for set in children(lane, "childLaneSet") {
                self.warnings
                    .add("Вложенные дорожки показаны отдельными разделами.");
                lanes.extend(children(set, "lane"));
            }
        }
        p["sections"] = json!(sections);
        let mut nodes = Vec::new();
        let mut indices = HashMap::new();
        let mut notes = Vec::new();
        let mut fixed = Vec::new();
        let mut flows = Vec::new();
        for n in scope
            .children()
            .filter(|n| n.tag_name().namespace() == Some(MODEL))
        {
            if let Some((kind, notation)) = self.node_type(n) {
                let raw = source(n);
                let display = named(n).unwrap_or_else(|| {
                    if raw.is_empty() {
                        model::bpmn_style(notation).unwrap().label
                    } else {
                        raw
                    }
                });
                let mut node = json!({"id":id(self.prefix,"node",n),"sourceId":raw,"bpmnElement":tag(n),"name":display,"kind":kind,"bpmnType":notation,
                    "x":0,"y":0,"shape":"rect","color":match kind{"input"=>"#388e7b","output"=>"#a16e3e",_=>"#5465b0"},"section":members.get(&n.id()).map(String::as_str).unwrap_or(""),
                    "transformation":docs(n),"inputs":self.interface(n,"dataInputAssociation","sourceRef"),"outputs":self.interface(n,"dataOutputAssociation","targetRef")});
                if sub(n) {
                    node["childProcessId"] = json!(id(self.prefix, "process", n));
                }
                if tag(n) == "callActivity" {
                    if let Some(child) = n
                        .attribute("calledElement")
                        .and_then(|r| self.resolve(n, r))
                        .filter(|c| {
                            c.has_tag_name((MODEL, "process"))
                                && c.parent_element() == Some(scope.document().root_element())
                        })
                    {
                        node["childProcessId"] = json!(id(self.prefix, "process", child));
                    }
                }
                charge(&mut self.remaining_bytes, &node)?;
                indices.insert(n.id(), nodes.len());
                nodes.push(node);
                fixed.push(
                    self.positions
                        .get(raw)
                        .map(|&(x, y, w, h)| (x + w / 2. - 111., y + h / 2. - 32.)),
                );
            } else {
                match tag(n) {
                    "sequenceFlow" => flows.push(n),
                    "textAnnotation" => {
                        let t = children(n, "text").map(text).collect::<Vec<_>>().join("\n");
                        let (x, y) = self
                            .positions
                            .get(source(n))
                            .map(|b| (b.0, b.1))
                            .unwrap_or((70. + notes.len() as f64 * 230., 10.));
                        notes.push(json!({"id":id(self.prefix,"note",n),"sourceId":source(n),"text":t,"x":x,"y":y}));
                        charge(&mut self.remaining_bytes, notes.last().unwrap())?;
                    }
                    "documentation"
                    | "extensionElements"
                    | "laneSet"
                    | "dataObject"
                    | "dataObjectReference"
                    | "dataStoreReference"
                    | "ioSpecification"
                    | "dataInputAssociation"
                    | "dataOutputAssociation"
                    | "incoming"
                    | "outgoing"
                    | "association" => {}
                    other => self.warnings.add(format!(
                        "Элементы {other} не имеют отдельного представления в редакторе."
                    )),
                }
            }
        }
        let mut edges = Vec::new();
        for e in flows {
            let ix = |k| {
                e.attribute(k)
                    .and_then(|raw| self.resolve(e, raw))
                    .and_then(|n| indices.get(&n.id()))
                    .copied()
            };
            let (Some(a), Some(b)) = (ix("sourceRef"), ix("targetRef")) else {
                self.warnings.add(format!(
                    "Стрелка «{}» пропущена: один из концов отсутствует в процессе.",
                    source(e)
                ));
                continue;
            };
            // Управляющая стрелка несёт только данные, объявленные у обоих концов.
            let inputs: HashSet<_> = nodes[b]["inputs"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_str)
                .collect();
            let data: Vec<_> = nodes[a]["outputs"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_str)
                .filter(|v| inputs.contains(v))
                .collect();
            edges.push(json!({"id":id(self.prefix,"edge",e),"sourceId":source(e),"name":named(e).unwrap_or(""),
                "condition":children(e,"conditionExpression").map(text).collect::<Vec<_>>().join("\n"),"description":docs(e),
                "from":nodes[a]["id"],"to":nodes[b]["id"],"color":"#748299","width":2,"style":"orthogonal",
                "fromPort":{"side":"right","t":0.5},"toPort":{"side":"left","t":0.5},"data":data}));
            charge(&mut self.remaining_bytes, edges.last().unwrap())?;
        }
        p["edges"] = Value::Array(edges);
        p["nodes"] = Value::Array(nodes);
        p["notes"] = Value::Array(notes);
        if fixed.iter().any(Option::is_none) {
            model::auto_layout(&mut p)?;
        }
        let offset = fixed
            .iter()
            .flatten()
            .map(|(x, _)| *x)
            .reduce(f64::max)
            .map_or(0., |r| r + 330.);
        for (n, xy) in p["nodes"].as_array_mut().unwrap().iter_mut().zip(fixed) {
            if let Some((x, y)) = xy {
                n["x"] = json!(x);
                n["y"] = json!(y);
            } else if offset != 0. {
                n["x"] = json!(n["x"].as_f64().unwrap() + offset);
            }
        }
        Ok(p)
    }
}

pub fn import(xml: &str, prefix: &str, file: &str) -> Result<Value, String> {
    if xml.len() > MAX_XML {
        return Err("Размер XML превышает 4 МиБ.".into());
    }
    if prefix.is_empty()
        || prefix.len() > 80
        || !prefix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("Некорректный префикс идентификаторов импорта.".into());
    }
    if has_doctype(xml) {
        return Err("BPMN XML с DTD не поддерживается.".into());
    }
    let options = ParsingOptions {
        allow_dtd: false,
        nodes_limit: 60_000,
        entity_resolver: None,
    };
    let doc = Document::parse_with_options(xml.trim_start_matches('\u{feff}'), options)
        .map_err(|e| format!("Невозможно прочитать BPMN XML: {e}"))?;
    let root = doc.root_element();
    if !root.has_tag_name((MODEL, "definitions")) {
        return Err("Ожидается definitions в пространстве имён BPMN 2.0 MODEL.".into());
    }
    if root.descendants().any(|e| e.ancestors().nth(96).is_some()) {
        return Err("Слишком большая вложенность XML (до 95 уровней).".into());
    }
    let mut ctx = Importer::read(root, prefix)?;
    ctx.collect_data()?;
    let mut scopes: VecDeque<_> = children(root, "process").collect();
    if scopes.is_empty() {
        return Err("В документе не найден процесс BPMN.".into());
    }
    let mut processes = Vec::new();
    while let Some(scope) = scopes.pop_front() {
        processes.push(ctx.process(scope)?);
        scopes.extend(
            scope
                .children()
                .filter(|n| n.tag_name().namespace() == Some(MODEL) && sub(*n)),
        );
    }
    let fallback = file.rsplit(['\\', '/']).next().unwrap_or("").trim();
    let fallback = fallback
        .rsplit_once('.')
        .map_or(fallback, |(stem, _)| stem)
        .trim();
    let title = named(root).unwrap_or(if fallback.is_empty() {
        "Импорт BPMN"
    } else {
        fallback
    });
    let project =
        json!({"version":1,"name":title,"datasets":ctx.datasets,"processes":processes,"links":[]});
    if serde_json::to_vec(&project).unwrap().len() + 48 > MAX_XML {
        return Err("Импортированная модель превышает 4 МиБ.".into());
    }
    model::validate(&project)?;
    Ok(json!({"project":project,"warnings":ctx.warnings.finish()}))
}

fn charge(remaining: &mut usize, value: &Value) -> Result<(), String> {
    // The expanded JSON can exceed the XML size even when many tasks have no attributes.
    *remaining = remaining
        .checked_sub(serde_json::to_vec(value).unwrap().len() + 1)
        .ok_or("Импортированная модель превышает 4 МиБ.")?;
    Ok(())
}

#[cfg(test)]
#[path = "bpmn_import_tests.rs"]
mod tests;
