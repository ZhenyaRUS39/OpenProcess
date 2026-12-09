use super::import;
use serde_json::Value;

const OPEN: &str = r#"<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:vendor="urn:vendor">"#;
fn parse(inner: &str) -> Result<Value, String> {
    import(
        &format!("{OPEN}{inner}</definitions>"),
        "test-prefix",
        "пример.bpmn",
    )
}

#[test]
fn sample_imports_lanes_flows_data_notes_and_shapes() {
    let xml = include_str!("../../examples/order-approval.bpmn");
    let result = import(xml, "example", "order-approval.bpmn").unwrap();
    let project = &result["project"];
    crate::model::validate(project).unwrap();
    let p = &project["processes"][0];
    let nodes = p["nodes"].as_array().unwrap();
    let review = nodes
        .iter()
        .find(|n| n["sourceId"] == "ReviewOrder")
        .unwrap();
    assert!(!review["inputs"].as_array().unwrap().is_empty());
    assert!(p["edges"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["condition"].as_str().is_some_and(|s| !s.is_empty())));
}

#[test]
fn nested_processes_exclude_extensions_and_preserve_scopes() {
    let result=parse(r#"<collaboration id="c"><participant id="pool" name="Клиент" processRef="p"/></collaboration><process id="p"><documentation>описание</documentation>
    <extensionElements><vendor:task id="N"/><task id="hidden"/></extensionElements><subProcess id="N" name="Вложенный"><task id="T"/></subProcess><task id="U"/>
    <sequenceFlow id="good" sourceRef="N" targetRef="U"/><sequenceFlow id="bad" sourceRef="T" targetRef="U"/></process>"#).unwrap();
    let ps = result["project"]["processes"].as_array().unwrap();
    assert_eq!(ps.len(), 2);
    assert_eq!(ps[0]["name"], "Клиент");
    assert_eq!(ps[0]["description"], "описание");
    assert_eq!(ps[0]["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(ps[0]["edges"].as_array().unwrap().len(), 1);
    assert_eq!(ps[0]["nodes"][0]["childProcessId"], ps[1]["id"]);
    assert_eq!(ps[1]["nodes"][0]["sourceId"], "T");
    assert!(!result["warnings"].as_array().unwrap().is_empty());
}

#[test]
fn mixed_layout_preserves_the_di_center_and_assigns_other_nodes() {
    let result=parse(r#"<process id="p"><laneSet><lane id="l" name="Ответственный"><flowNodeRef>a</flowNodeRef></lane></laneSet><textAnnotation id="note"><text>Текст</text></textAnnotation><task id="a"/><task id="b"/><intermediateCatchEvent id="c"><timerEventDefinition/></intermediateCatchEvent></process>
    <d:BPMNDiagram xmlns:d="http://www.omg.org/spec/BPMN/20100524/DI"><d:BPMNPlane bpmnElement="p"><d:BPMNShape bpmnElement="a">
    <dc:Bounds xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" x="100" y="50" width="100" height="60"/></d:BPMNShape></d:BPMNPlane></d:BPMNDiagram>"#).unwrap();
    let nodes = result["project"]["processes"][0]["nodes"]
        .as_array()
        .unwrap();
    assert_eq!(
        nodes[0]["section"],
        result["project"]["processes"][0]["sections"][0]["id"]
    );
    assert_eq!(
        result["project"]["processes"][0]["notes"][0]["text"],
        "Текст"
    );
    assert_eq!(nodes[0]["x"].as_f64(), Some(39.));
    assert_eq!(nodes[0]["y"].as_f64(), Some(48.));
    assert_ne!(nodes[1]["y"], nodes[2]["y"]);
    assert_eq!(nodes[2]["bpmnType"], "timer");
}

#[test]
fn refuses_wrong_namespace_duplicate_ids_dtd_and_unbounded_depth() {
    assert!(import("<definitions><process id='p'/></definitions>", "id", "a").is_err());
    assert!(parse("<process id='p'><task id='a'/><task id='a'/></process>").is_err());
    assert!(import(
        &format!("<!DOCTYPE definitions>{OPEN}<process id='p'/></definitions>"),
        "id",
        "a"
    )
    .is_err());
    assert!(parse(&format!(
        "<process id='p'>{}{}</process>",
        "<subProcess>".repeat(150),
        "</subProcess>".repeat(150)
    ))
    .is_err());
}

#[test]
fn exported_flow_condition_and_subprocess_reference_are_preserved() {
    let r=parse(r#"<process id="p"><subProcess id="s"/><task id="t"/><sequenceFlow id="f" sourceRef="s" targetRef="t" name="Да"><conditionExpression>amount &gt; 0</conditionExpression></sequenceFlow></process>"#).unwrap();
    let p = &r["project"];
    let file = crate::export::xlsx(p).unwrap();
    let text = String::from_utf8_lossy(&file);
    assert!(
        text.contains("Условие перехода")
            && text.contains("amount &gt; 0")
            && text.contains("ID вложенного процесса")
    );
    for (path, value) in [
        ("/processes/0/edges/0/name", serde_json::json!(false)),
        ("/processes/0/edges/0/condition", serde_json::json!(0)),
        (
            "/processes/0/nodes/0/childProcessId",
            serde_json::json!("absent"),
        ),
    ] {
        let mut invalid = p.clone();
        *invalid.pointer_mut(path).unwrap() = value;
        assert!(crate::model::validate(&invalid).is_err());
    }
}

#[test]
fn task_gateway_and_event_families_map_to_supported_notation() {
    for (element, notation) in [
        ("task", "task"),
        ("userTask", "task"),
        ("businessRuleTask", "task"),
        ("manualTask", "task"),
        ("serviceTask", "task"),
        ("receiveTask", "task"),
        ("sendTask", "task"),
        ("scriptTask", "task"),
        ("exclusiveGateway", "exclusive"),
        ("parallelGateway", "parallel"),
        ("inclusiveGateway", "inclusive"),
        ("eventBasedGateway", "eventBased"),
        ("startEvent", "start"),
        ("endEvent", "end"),
        ("intermediateCatchEvent", "intermediate"),
        ("intermediateThrowEvent", "intermediate"),
    ] {
        let r = parse(&format!("<process id='p'><{element} id='x'/></process>")).unwrap();
        assert_eq!(
            r["project"]["processes"][0]["nodes"][0]["bpmnType"],
            notation
        );
    }
}

#[test]
fn qname_references_share_data_and_imports_get_disjoint_ids() {
    let xml = OPEN.replace(
        "xmlns:vendor",
        "xmlns:local='urn:example' targetNamespace='urn:example' xmlns:vendor",
    ) + r#"<process id="p"><dataObject id="data"/><dataObjectReference id="ref" dataObjectRef="local:data" name="Входящий документ"/>
        <startEvent id="a"><messageEventDefinition/><dataOutputAssociation><targetRef>ref</targetRef></dataOutputAssociation></startEvent>
        <task id="b"><dataInputAssociation><sourceRef>local:data</sourceRef></dataInputAssociation></task>
        <sequenceFlow id="f" sourceRef="local:a" targetRef="b"/></process></definitions>"#;
    let a = import(&xml, "one", "a").unwrap();
    let b = import(&xml, "two", "b").unwrap();
    let p = &a["project"];
    let proc = &p["processes"][0];
    assert_eq!(p["datasets"].as_array().unwrap().len(), 1);
    assert_eq!(p["datasets"][0]["name"], "Входящий документ");
    assert_eq!(proc["nodes"][0]["bpmnType"], "message");
    assert_eq!(proc["nodes"][0]["outputs"], proc["edges"][0]["data"]);
    assert_eq!(proc["nodes"][1]["inputs"], proc["edges"][0]["data"]);
    assert_ne!(
        proc["nodes"][0]["id"],
        b["project"]["processes"][0]["nodes"][0]["id"]
    );
}

#[test]
fn an_import_too_large_to_save_fails_before_returning_a_project() {
    let xml = format!("<process id='p'>{}</process>", "<task/>".repeat(28000));
    assert!(parse(&xml).err().is_some_and(|e| e.contains("МиБ")));
}
