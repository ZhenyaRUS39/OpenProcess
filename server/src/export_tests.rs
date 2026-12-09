use super::xlsx;
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn block_sheet_keeps_all_data_and_appends_notation_and_both_display_flags() {
    let legacy = json!({"id":"legacy","name":"Узел","kind":"step","shape":"rect","color":"#123456",
        "inputs":["a","b"],"outputs":["a","b"],"section":"","x":0,"y":0,"transformation":""});
    let mut gateway = legacy.clone();
    gateway["id"] = json!("g");
    gateway["bpmnType"] = json!("exclusive");
    gateway["collapsedInputs"] = json!(true);
    gateway["collapsedOutputs"] = json!(false);
    let doc = json!({"version":1,"name":"Проект","datasets":[{"id":"a","name":"Первое","color":"#123456"},
        {"id":"b","name":"Второе","color":"#abcdef"}],"processes":[{"id":"p","name":"Процесс","sections":[],
        "nodes":[gateway,legacy],"edges":[],"notes":[]}],"links":[]});
    let sheets = super::workbook_sheets(&doc);
    let rows = &sheets.iter().find(|s| s.name == "Блоки").unwrap().rows;
    assert_eq!(
        &rows[0][12..15],
        ["Нотация", "Входы свёрнуты", "Выходы свёрнуты"]
    );
    assert_eq!(&rows[1][13..15], ["Да", "Нет"]);
    assert_eq!(&rows[2][13..15], ["Нет", "Нет"]);
    assert_eq!(rows[1][12], "Исключающий шлюз");
    assert_eq!(rows[2][12], "Карточка данных");
    assert_eq!(&rows[1][5..7], ["Первое\nВторое", "Первое\nВторое"]);
}

#[test]
fn workbook_contains_related_sheets_and_literal_text_cells() {
    let doc = json!({"version":1,"name":"Проект","datasets":[{"id":"a","name":"=Имя <A> & B","color":"#228899"}],
        "processes":[{"id":"p","name":"Заказы","sections":[],"notes":[],
          "nodes":[{"id":"n","name":"Оператор","kind":"step","shape":"round","x":0,"y":0,
            "color":"#debbbb","inputs":["a"],"outputs":["a"],"section":"",
            "transformation":"Проверка","rules":[{"input":"a","output":"a"}]}],"edges":[]}],
        "links":[]});
    let bytes = xlsx(&doc).unwrap();
    let mut entries = BTreeMap::new();
    let mut at = 0;
    while bytes[at..].starts_with(b"PK\x03\x04") {
        let size = u32::from_le_bytes(bytes[at + 18..at + 22].try_into().unwrap()) as usize;
        let namesize = u16::from_le_bytes(bytes[at + 26..at + 28].try_into().unwrap()) as usize;
        let extra = u16::from_le_bytes(bytes[at + 28..at + 30].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(&bytes[at + 30..at + 30 + namesize]).unwrap();
        let start = at + 30 + namesize + extra;
        entries.insert(
            name,
            std::str::from_utf8(&bytes[start..start + size]).unwrap(),
        );
        at = start + size;
    }
    assert!(bytes[at..].starts_with(b"PK\x01\x02"));
    assert!(bytes[bytes.len() - 22..].starts_with(b"PK\x05\x06"));
    for part in [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/_rels/workbook.xml.rels",
    ] {
        assert!(entries.contains_key(part));
    }
    let book = entries["xl/workbook.xml"];
    for sheet in [
        "Данные",
        "Процессы",
        "Блоки",
        "Стрелки",
        "Преобразования",
        "Связи процессов",
    ] {
        assert!(book.contains(sheet), "Нет листа {sheet}");
    }
    assert!(entries
        .values()
        .any(|xml| xml.contains("=Имя &lt;A&gt; &amp; B")));
    assert!(entries
        .values()
        .any(|xml| xml.contains("Оператор") && xml.contains("Проверка")));
    assert!(entries.values().all(|xml| !xml.contains("<f>")));
}
