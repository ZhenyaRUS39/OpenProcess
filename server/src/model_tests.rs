use super::{auto_layout, trace, validate};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn node(id: &str, inputs: &[&str], outputs: &[&str]) -> Value {
    json!({"id": id, "name": id, "kind": "step", "x": 0, "y": 0,
        "color": "#abded5", "shape": "rect", "inputs": inputs, "outputs": outputs,
        "section": "", "transformation": "Очистить и сверить"})
}

fn edge(id: &str, from: &str, to: &str, data: &str) -> Value {
    json!({"id": id, "from": from, "to": to, "data": [data], "color": "#123456",
        "width": 2, "style": "orthogonal", "fromPort":{"side":"right","t":0.5},
        "toPort":{"side":"left","t":0.3}})
}

fn project() -> Value {
    let mut split = node("split", &["a", "c"], &["b", "d"]);
    split["kind"] = json!("output");
    let mut end = node("end", &["b"], &[]);
    end["kind"] = json!("input");
    split["rules"] = json!([{"input":"a","output":"b"},{"input":"c","output":"d"}]);
    let datasets = ["a", "b", "c", "d"].map(|id| json!({"id":id,"name":id,"color":"#123456"}));
    json!({"version":1, "name":"Проверка", "datasets":datasets,
        "processes":[{"id":"p","name":"Начало","sections":[],"notes":[],
          "nodes":[node("start",&[],&["a"]),node("peer",&[],&["c"]),split,
             node("side",&["d"],&[]),node("unrelated",&[],&["a"])],
          "edges":[edge("a1","start","split","a"),edge("c1","peer","split","c"),
             edge("d1","split","side","d")]},
          {"id":"q","name":"Приём","sections":[],"notes":[],
           "nodes":[end],"edges":[]}],
        "links":[{"id":"transfer","fromProcess":"p","fromNode":"split",
          "toProcess":"q","toNode":"end","data":["b"]}]})
}

fn strings(values: &Value) -> BTreeSet<&str> {
    values
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect()
}

#[test]
fn a_chosen_port_does_not_cross_an_unrelated_same_name_port_or_constant() {
    let mut doc = project();
    doc["processes"][0]["nodes"][2]["outputs"] = json!(["a", "b", "d"]);
    let run = |project: &Value, side| {
        super::trace_port(project, "p", "split", "a", "upstream", Some(side)).unwrap()
    };
    assert_eq!(run(&doc, "outputs")["nodes"], json!(["split"]));
    assert_eq!(run(&doc, "inputs")["nodes"], json!(["start", "split"]));
    let split = &mut doc["processes"][0]["nodes"][2];
    split["constants"] = json!(["b"]);
    assert!(validate(&doc).is_err());
    doc["processes"][0]["nodes"][2]
        .as_object_mut()
        .unwrap()
        .remove("rules");
    assert_eq!(
        trace(&doc, "q", "end", "b", "upstream").unwrap()["nodes"],
        json!(["split", "end"])
    );
    assert_eq!(
        trace(&doc, "p", "start", "a", "downstream").unwrap()["links"],
        json!([])
    );
}

#[test]
fn optional_wiki_requires_text_and_a_string_timestamp() {
    let mut doc = project();
    assert!(validate(&doc).is_ok());
    doc["wiki"] = json!({"text":"# Документ","generatedAt":"2026-01-01T12:00:00Z"});
    assert!(validate(&doc).is_ok());
    for invalid in [
        Value::Null,
        json!([]),
        json!({"text":"   ","generatedAt":"today"}),
        json!({"text":"ok","generatedAt":42}),
        json!({"text":"ok"}),
    ] {
        doc["wiki"] = invalid;
        assert!(validate(&doc).is_err(), "accepted {}", doc["wiki"]);
    }
}

#[test]
fn targeted_trace_crosses_process_boundaries_without_sibling_routes() {
    let doc = project();
    let result = trace(&doc, "p", "split", "b", "both").unwrap();
    assert_eq!(
        strings(&result["nodes"]),
        BTreeSet::from(["start", "split", "end"])
    );
    assert_eq!(strings(&result["edges"]), BTreeSet::from(["a1"]));
    assert_eq!(strings(&result["links"]), BTreeSet::from(["transfer"]));
    assert_eq!(
        result["connections"],
        json!([
            {"from":"start","to":"split","data":["a"]},
            {"from":"split","to":"end","data":["b"]}
        ])
    );
    let steps = result["steps"].as_array().unwrap();
    assert_eq!(
        steps
            .iter()
            .map(|s| s["nodeId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["start", "split", "end"]
    );
    assert_eq!(steps[1]["inputs"], json!(["a"]));
    assert_eq!(steps[1]["outputs"], json!(["b"]));
    assert_eq!(steps[1]["transformation"], "Очистить и сверить");
    assert_eq!(steps[2]["processId"], "q");
}

#[test]
fn a_multi_data_arrow_reports_only_the_values_traced() {
    let mut doc = project();
    doc["processes"][0]["nodes"][0]["outputs"] = json!(["a", "c"]);
    doc["processes"][0]["edges"][0]["data"] = json!(["c", "a"]);
    let result = trace(&doc, "q", "end", "b", "upstream").unwrap();
    assert_eq!(result["connections"][0]["data"], json!(["a"]));
}

#[test]
fn directions_are_independent_and_cycles_terminate() {
    let mut doc = project();
    doc["processes"][0]["nodes"][0]["inputs"] = json!(["b"]);
    doc["processes"][0]["edges"]
        .as_array_mut()
        .unwrap()
        .push(edge("loop", "split", "start", "b"));
    let upstream = trace(&doc, "q", "end", "b", "upstream").unwrap();
    assert_eq!(strings(&upstream["edges"]), BTreeSet::from(["a1", "loop"]));
    let downstream = trace(&doc, "q", "end", "b", "downstream").unwrap();
    assert_eq!(strings(&downstream["nodes"]), BTreeSet::from(["end"]));
    assert_eq!(downstream["links"], json!([]));
}

#[test]
fn implicit_all_to_all_and_explicit_empty_rules() {
    let mut doc = project();
    doc["processes"][0]["nodes"][2]
        .as_object_mut()
        .unwrap()
        .remove("rules");
    let all = trace(&doc, "p", "start", "a", "downstream").unwrap();
    assert_eq!(
        strings(&all["nodes"]),
        BTreeSet::from(["start", "split", "end", "side"])
    );
    doc["processes"][0]["nodes"][2]["rules"] = json!([]);
    let stopped = trace(&doc, "p", "start", "a", "downstream").unwrap();
    assert_eq!(
        strings(&stopped["nodes"]),
        BTreeSet::from(["start", "split"])
    );
}

#[test]
fn detached_edges_validate_and_never_carry_data() {
    let mut doc = project();
    let e = &mut doc["processes"][0]["edges"][0];
    e["to"] = Value::Null;
    e["toPoint"] = json!({"x":50,"y":140});
    validate(&doc).unwrap();
    assert_eq!(
        trace(&doc, "p", "start", "a", "downstream").unwrap()["edges"],
        json!([])
    );
    doc["processes"][0]["edges"][0]["toPoint"] = Value::Null;
    assert!(validate(&doc).is_err());
}

#[test]
fn rejects_broken_references_duplicates_wrong_types_and_port_ranges() {
    let doc = project();
    validate(&doc).unwrap();
    for (pointer, value) in [
        ("/processes", json!([])),
        ("/datasets/0/color", json!("#abc")),
        ("/processes/1/nodes/0/id", json!("split")),
        ("/links/0/fromProcess", json!("q")),
        ("/processes/0/edges/0/data/0", json!("c")),
        ("/processes/0/edges/0/fromPort/t", json!(1.01)),
        ("/processes/0/edges/0/fromPort/side", json!("unknown")),
        ("/processes/0/nodes/2/rules/0/output", json!("a")),
        ("/processes/0/nodes/1/section", json!("missing")),
        ("/processes/0/nodes/0/x", json!("8")),
    ] {
        let mut invalid = doc.clone();
        *invalid.pointer_mut(pointer).unwrap() = value;
        assert!(
            validate(&invalid)
                .unwrap_err()
                .chars()
                .any(|c| ('А'..='я').contains(&c)),
            "{pointer}"
        );
    }
}

#[test]
fn same_data_on_both_ports_traces_the_producer_and_the_consumer() {
    let mut doc = project();
    let q = &mut doc["processes"][1];
    q["nodes"][0]["outputs"] = json!(["b"]);
    q["nodes"]
        .as_array_mut()
        .unwrap()
        .push(node("consumer", &["b"], &[]));
    q["edges"] = json!([edge("sent", "end", "consumer", "b")]);
    let result = trace(&doc, "q", "end", "b", "both").unwrap();
    assert_eq!(
        strings(&result["nodes"]),
        BTreeSet::from(["start", "split", "end", "consumer"])
    );
    assert_eq!(strings(&result["edges"]), BTreeSet::from(["a1", "sent"]));
    assert_eq!(strings(&result["links"]), BTreeSet::from(["transfer"]));
}

#[test]
fn links_connect_output_to_input_in_different_processes() {
    for (index, kind) in [(0, "step"), (1, "output")] {
        let mut doc = project();
        doc["processes"][index]["nodes"][if index == 0 { 2 } else { 0 }]["kind"] = json!(kind);
        assert!(validate(&doc).is_err());
    }
    let mut doc = project();
    let end = doc["processes"][1]["nodes"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    doc["processes"][0]["nodes"]
        .as_array_mut()
        .unwrap()
        .push(end);
    doc["links"][0]["toProcess"] = json!("p");
    assert!(validate(&doc).is_err());
}

#[test]
fn layout_places_cycles_and_components_at_distinct_stable_positions() {
    let mut doc = project();
    let p = &mut doc["processes"][0];
    p["nodes"][0]["inputs"] = json!(["b"]);
    p["edges"]
        .as_array_mut()
        .unwrap()
        .push(edge("loop", "split", "start", "b"));
    auto_layout(p).unwrap();
    let positions = |p: &Value| {
        p["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| (n["x"].as_i64().unwrap(), n["y"].as_i64().unwrap()))
            .collect::<Vec<_>>()
    };
    let first = positions(p);
    assert_eq!(first.iter().collect::<BTreeSet<_>>().len(), 5);
    assert!(first[1].0 < first[2].0);
    assert!(first[2].0 < first[3].0);
    auto_layout(p).unwrap();
    assert_eq!(first, positions(p));
}

#[test]
fn layout_leaves_space_below_tall_cards_with_many_data_rows() {
    let mut process = json!({"nodes":[
        node("big", &["a","b","c","d","e","f","g","h","i","j"], &[]),
        node("other", &[], &[])], "edges":[]});
    process["nodes"][0]["name"] = json!("Название для карточки с двумя строками заголовка");
    auto_layout(&mut process).unwrap();
    let big = &process["nodes"][0];
    let other = &process["nodes"][1];
    assert_eq!(big["x"], other["x"]);
    let height = 41 + 2 * 22 + 2 * 23 + 12 + 10 * 18;
    assert!(other["y"].as_u64().unwrap() >= big["y"].as_u64().unwrap() + height + 44);
}

#[test]
fn bpmn_type_and_fold_flags_are_optional_and_validate_their_types() {
    let mut doc = project();
    validate(&doc).unwrap();
    for notation in [
        "task",
        "subprocess",
        "start",
        "intermediate",
        "end",
        "message",
        "timer",
        "exclusive",
        "parallel",
        "inclusive",
        "eventBased",
        "ellipse",
    ] {
        let n = &mut doc["processes"][0]["nodes"][0];
        n["bpmnType"] = json!(notation);
        n["collapsedInputs"] = json!(true);
        n["collapsedOutputs"] = json!(false);
        validate(&doc).unwrap();
    }
    for (key, value) in [
        ("bpmnType", json!("unknown")),
        ("bpmnType", Value::Null),
        ("collapsedInputs", json!("true")),
        ("collapsedOutputs", json!(0)),
        ("collapsedOutputs", Value::Null),
    ] {
        let mut invalid = doc.clone();
        invalid["processes"][0]["nodes"][0][key] = value;
        assert!(validate(&invalid).unwrap_err().contains(key));
    }
}

#[test]
fn folding_either_interface_reduces_its_height_without_changing_data() {
    let p = json!({"nodes":[node("a", &["a","b","c","d"], &["x","y","z"]),
        node("b",&[],&[])], "edges":[]});
    let y = |inputs, outputs| {
        let mut process = p.clone();
        process["nodes"][0]["collapsedInputs"] = json!(inputs);
        process["nodes"][0]["collapsedOutputs"] = json!(outputs);
        auto_layout(&mut process).unwrap();
        assert_eq!(process["nodes"][0]["inputs"], p["nodes"][0]["inputs"]);
        assert_eq!(process["nodes"][0]["outputs"], p["nodes"][0]["outputs"]);
        process["nodes"][1]["y"].as_i64().unwrap()
    };
    assert!(y(true, false) < y(false, false));
    assert!(y(false, true) < y(false, false));
    assert!(y(true, true) < y(true, false));
}

#[test]
fn layout_reserves_the_shape_and_its_title_above_folded_interfaces() {
    for (notation, minimum_height) in [
        ("start", 56 + 32 + 54 + 58),
        ("intermediate", 56 + 32 + 54 + 58),
        ("end", 56 + 32 + 54 + 58),
        ("message", 56 + 32 + 54 + 58),
        ("timer", 56 + 32 + 54 + 58),
        ("exclusive", 66 + 32 + 54 + 58),
        ("parallel", 66 + 32 + 54 + 58),
        ("inclusive", 66 + 32 + 54 + 58),
        ("eventBased", 66 + 32 + 54 + 58),
        ("task", 74 + 32 + 58),
        ("subprocess", 74 + 32 + 58),
        ("ellipse", 68 + 32 + 58),
    ] {
        let mut process = json!({"nodes":[node("figure",&[],&[]),node("next",&[],&[])],"edges":[]});
        let n = &mut process["nodes"][0];
        n["name"] = json!("Длинное название, которое будет перенесено на две строки");
        n["bpmnType"] = json!(notation);
        n["collapsedInputs"] = json!(true);
        n["collapsedOutputs"] = json!(true);
        auto_layout(&mut process).unwrap();
        let y = |i: usize| process["nodes"][i]["y"].as_i64().unwrap();
        assert!(y(1) - y(0) >= minimum_height + 44, "{notation}");
    }
}
