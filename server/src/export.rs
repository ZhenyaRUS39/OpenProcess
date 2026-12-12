use crate::model::{bpmn_style, validate};
use serde_json::Value;
use std::{collections::HashMap, fmt::Write};

const SHEET_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";

fn xml_text(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for (index, ch) in raw.char_indices() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\r' => escaped.push_str("&#13;"),
            c if (c < ' ' && c != '\n' && c != '\t') || matches!(c, '\u{fffe}' | '\u{ffff}') => {
                write!(escaped, "_x{:04X}_", c as u32).unwrap();
            }
            '_' if raw.as_bytes().get(index + 1..index + 7).is_some_and(|s| {
                matches!(s[0], b'x' | b'X')
                    && s[1..5].iter().all(u8::is_ascii_hexdigit)
                    && s[5] == b'_'
            }) =>
            {
                escaped.push_str("_x005F_");
            }
            c => escaped.push(c),
        }
    }
    escaped
}

struct Sheet {
    name: &'static str,
    rows: Vec<Vec<String>>,
}

impl Sheet {
    fn new(name: &'static str, headers: &[&str]) -> Self {
        Self {
            name,
            rows: vec![headers.iter().map(|s| s.to_string()).collect()],
        }
    }

    fn xml(&self) -> Result<String, String> {
        if self.rows.len() > 1_048_576 {
            return Err(format!(
                "Превышен лимит строк Excel на листе «{}».",
                self.name
            ));
        }
        let mut result = format!(
            r#"<worksheet xmlns="{SHEET_NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>"#
        );
        for col in 0..self.rows[0].len() {
            let width = self
                .rows
                .iter()
                .filter_map(|r| r.get(col))
                .map(|c| c.chars().count())
                .max()
                .unwrap_or(10)
                .clamp(10, 58)
                + 3;
            write!(
                result,
                r#"<col min="{0}" max="{0}" width="{1}" customWidth="1"/>"#,
                col + 1,
                width
            )
            .unwrap();
        }
        result.push_str("</cols><sheetData>");
        for (r, row) in self.rows.iter().enumerate() {
            write!(result, r#"<row r="{}">"#, r + 1).unwrap();
            for (col, value) in row.iter().enumerate() {
                if value.encode_utf16().count() > 32767 {
                    return Err(format!(
                        "Текст на листе «{}», строка {}, превышает лимит Excel в 32 767 символов.",
                        self.name,
                        r + 1
                    ));
                }
                let letter = (b'A' + col as u8) as char;
                let style = usize::from(r == 0);
                write!(result,r#"<c r="{letter}{}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,r+1,xml_text(value)).unwrap();
            }
            result.push_str("</row>");
        }
        let last = (b'A' + self.rows[0].len() as u8 - 1) as char;
        write!(
            result,
            r#"</sheetData><autoFilter ref="A1:{last}{}"/></worksheet>"#,
            self.rows.len()
        )
        .unwrap();
        Ok(result)
    }
}

fn items<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

fn workbook_sheets(p: &Value) -> Vec<Sheet> {
    let mut processes = Sheet::new("Процессы", &["ID процесса", "Процесс", "Проект"]);
    let mut blocks = Sheet::new(
        "Блоки",
        &[
            "ID блока",
            "Процесс",
            "Блок",
            "Тип",
            "Секция",
            "Входные данные",
            "Выходные данные",
            "Преобразование",
            "Цвет",
            "Форма",
            "X",
            "Y",
            "Нотация",
            "Входы свёрнуты",
            "Выходы свёрнуты",
            "ID вложенного процесса",
        ],
    );
    let mut data = Sheet::new(
        "Данные",
        &[
            "ID данных",
            "Данные",
            "Цвет",
            "Тип",
            "Единица",
            "Период",
            "Одна строка",
            "Владелец",
            "Источник",
            "Редакция",
            "Лист",
            "Столбец",
            "Ключ",
            "Операция",
        ],
    );
    let mut arrows = Sheet::new(
        "Стрелки",
        &[
            "ID стрелки",
            "Процесс",
            "Начальный блок",
            "ID начала",
            "Конечный блок",
            "ID конца",
            "Данные",
            "Стиль",
            "Цвет",
            "Толщина",
            "Начальная точка",
            "Конечная точка",
            "Название стрелки",
            "Условие перехода",
        ],
    );
    let mut rules = Sheet::new(
        "Преобразования",
        &[
            "Процесс",
            "Блок",
            "ID блока",
            "Режим",
            "Входные данные",
            "Выходные данные",
            "Описание преобразования",
        ],
    );
    let mut links = Sheet::new(
        "Связи процессов",
        &[
            "ID связи",
            "Исходный процесс",
            "ID процесса",
            "Исходный блок",
            "ID блока",
            "Целевой процесс",
            "ID процесса-получателя",
            "Целевой блок",
            "ID блока-получателя",
            "Данные",
        ],
    );
    let mut sections = Sheet::new("Секции", &["ID секции", "Процесс", "Секция", "Цвет"]);
    let mut notes = Sheet::new("Заметки", &["ID заметки", "Процесс", "Текст", "X", "Y"]);
    let datasets: HashMap<_, _> = items(p, "datasets")
        .iter()
        .map(|d| (s(d, "id"), s(d, "name")))
        .collect();
    let names = |v: &Value, k: &str| {
        items(v, k)
            .iter()
            .map(|i| datasets[i.as_str().unwrap()])
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut processes_by_id = HashMap::new();
    let mut nodes_by_id = HashMap::new();
    for item in items(p, "datasets") {
        data.rows.push(vec![
            s(item, "id").into(),
            s(item, "name").into(),
            s(item, "color").into(),
            s(item, "valueType").into(),
            s(item, "unit").into(),
            s(item, "period").into(),
            s(item, "grain").into(),
            s(item, "owner").into(),
            s(item, "source").into(),
            s(item, "sourceVersion").into(),
            s(item, "sheet").into(),
            s(item, "column").into(),
            s(item, "keyField").into(),
            s(&item["calc"], "op").into(),
        ]);
    }
    for process in items(p, "processes") {
        let pid = s(process, "id");
        let pname = s(process, "name");
        processes_by_id.insert(pid, pname);
        processes
            .rows
            .push(vec![pid.into(), pname.into(), s(p, "name").into()]);
        let mut section_names = HashMap::new();
        for sect in items(process, "sections") {
            let id = s(sect, "id");
            let name = s(sect, "name");
            section_names.insert(id, name);
            sections.rows.push(vec![
                id.into(),
                pname.into(),
                name.into(),
                s(sect, "color").into(),
            ]);
        }
        for n in items(process, "nodes") {
            let id = s(n, "id");
            let name = s(n, "name");
            nodes_by_id.insert(id, name);
            let kind = match s(n, "kind") {
                "input" => "Вход",
                "output" => "Выход",
                _ => "Операция",
            };
            let shape = match s(n, "shape") {
                "round" => "Скруглённая",
                "cut" => "Срезанные углы",
                _ => "Прямоугольник",
            };
            let text = s(n, "transformation");
            let collapsed = |key: &str| if n[key] == true { "Да" } else { "Нет" };
            let ins = names(n, "inputs");
            let outs = names(n, "outputs");
            let section = section_names.get(s(n, "section")).copied().unwrap_or("");
            let mut add_rule = |mode: &str, a: &str, b: &str| {
                rules.rows.push(vec![
                    pname.into(),
                    name.into(),
                    id.into(),
                    mode.into(),
                    a.into(),
                    b.into(),
                    text.into(),
                ]);
            };
            for external in items(n, "externalInputs") {
                add_rule(
                    "Внешний вход",
                    s(external, "supplier"),
                    datasets[s(external, "dataId")],
                );
            }
            let constants = items(n, "constants");
            for output in constants {
                add_rule("Константа", "", datasets[output.as_str().unwrap()]);
            }
            match n["rules"].as_array() {
                None if !constants.is_empty() => {
                    for output in items(n, "outputs")
                        .iter()
                        .filter(|v| !constants.contains(v))
                    {
                        add_rule("Все входы", &ins, datasets[output.as_str().unwrap()]);
                    }
                }
                None => add_rule("Все входы ко всем выходам", &ins, &outs),
                Some(entries) if entries.is_empty() => {
                    add_rule("Внутренних зависимостей нет", "", "")
                }
                Some(entries) => {
                    for rule in entries {
                        add_rule(
                            match s(rule, "role") {
                                "filter" => "Отбор",
                                "key" => "Ключ",
                                _ => "По правилу",
                            },
                            datasets[s(rule, "input")],
                            datasets[s(rule, "output")],
                        );
                    }
                }
            }
            blocks.rows.push(vec![
                id.into(),
                pname.into(),
                name.into(),
                kind.into(),
                section.into(),
                ins,
                outs,
                text.into(),
                s(n, "color").into(),
                shape.into(),
                n["x"].to_string(),
                n["y"].to_string(),
                bpmn_style(s(n, "bpmnType"))
                    .map_or("Карточка данных", |style| style.label)
                    .into(),
                collapsed("collapsedInputs").into(),
                collapsed("collapsedOutputs").into(),
                s(n, "childProcessId").into(),
            ]);
        }
        for e in items(process, "edges") {
            let coord = |end: &str, port: &str, point: &str| {
                if e[end].is_null() {
                    format!("({}, {})", e[point]["x"], e[point]["y"])
                } else {
                    format!("{} · {}", s(&e[port], "side"), e[port]["t"])
                }
            };
            let a = s(e, "from");
            let b = s(e, "to");
            arrows.rows.push(vec![
                s(e, "id").into(),
                pname.into(),
                nodes_by_id
                    .get(a)
                    .copied()
                    .unwrap_or("Свободный конец")
                    .into(),
                a.into(),
                nodes_by_id
                    .get(b)
                    .copied()
                    .unwrap_or("Свободный конец")
                    .into(),
                b.into(),
                names(e, "data"),
                s(e, "style").into(),
                s(e, "color").into(),
                e["width"].to_string(),
                coord("from", "fromPort", "fromPoint"),
                coord("to", "toPort", "toPoint"),
                s(e, "name").into(),
                s(e, "condition").into(),
            ]);
        }
        for n in items(process, "notes") {
            notes.rows.push(vec![
                s(n, "id").into(),
                pname.into(),
                s(n, "text").into(),
                n["x"].to_string(),
                n["y"].to_string(),
            ]);
        }
    }
    for link in items(p, "links") {
        let a = s(link, "fromProcess");
        let b = s(link, "toProcess");
        let from = s(link, "fromNode");
        let to = s(link, "toNode");
        links.rows.push(vec![
            s(link, "id").into(),
            processes_by_id[a].into(),
            a.into(),
            nodes_by_id[from].into(),
            from.into(),
            processes_by_id[b].into(),
            b.into(),
            nodes_by_id[to].into(),
            to.into(),
            names(link, "data"),
        ]);
    }
    vec![
        processes, blocks, data, arrows, rules, links, sections, notes,
    ]
}

fn crc32(bytes: &[u8]) -> u32 {
    const TABLE: [u32; 256] = {
        let mut t = [0; 256];
        let mut i = 0;
        while i < 256 {
            let mut x = i as u32;
            let mut bit = 0;
            while bit < 8 {
                x = (x >> 1) ^ (0xedb88320 & 0u32.wrapping_sub(x & 1));
                bit += 1;
            }
            t[i] = x;
            i += 1;
        }
        t
    };
    let crc = bytes.iter().fold(u32::MAX, |crc, b| {
        (crc >> 8) ^ TABLE[((crc ^ *b as u32) & 255) as usize]
    });
    !crc
}

// Минимальный ZIP без сжатия, с локальными заголовками, CRC32 и каталогом.
// В архив попадают только внутренние имена частей Open XML.
fn zip(entries: Vec<(String, String)>) -> Result<Vec<u8>, String> {
    fn word(out: &mut Vec<u8>, n: u16) {
        out.extend(n.to_le_bytes());
    }
    fn dword(out: &mut Vec<u8>, n: u32) {
        out.extend(n.to_le_bytes());
    }
    fn size(n: usize) -> Result<u32, String> {
        n.try_into()
            .map_err(|_| "Книга превысила лимит формата ZIP.".into())
    }
    let mut out = Vec::new();
    let mut central = Vec::new();
    let count = entries.len() as u16;
    for (name, xml) in entries {
        let bytes = xml.as_bytes();
        let offset = size(out.len())?;
        let length = size(bytes.len())?;
        let mut common = Vec::with_capacity(26);
        for n in [20, 0, 0, 0, 33] {
            word(&mut common, n);
        } // версия, флаги, Store, время, 01.01.1980
        for n in [crc32(bytes), length, length] {
            dword(&mut common, n);
        }
        word(&mut common, name.len() as u16);
        word(&mut common, 0);
        dword(&mut out, 0x04034b50);
        out.extend(&common);
        out.extend(name.as_bytes());
        out.extend(bytes);
        dword(&mut central, 0x02014b50);
        word(&mut central, 20);
        central.extend(&common);
        for _ in 0..3 {
            word(&mut central, 0);
        }
        dword(&mut central, 0);
        dword(&mut central, offset);
        central.extend(name.as_bytes());
    }
    let offset = size(out.len())?;
    let length = size(central.len())?;
    out.extend(central);
    dword(&mut out, 0x06054b50);
    for n in [0, 0, count, count] {
        word(&mut out, n);
    }
    dword(&mut out, length);
    dword(&mut out, offset);
    word(&mut out, 0);
    Ok(out)
}

pub fn xlsx(project: &Value) -> Result<Vec<u8>, String> {
    validate(project)?;
    let mut entries = Vec::new();
    let mut types = format!(
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{MIME}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="{MIME}.styles+xml"/>"#
    );
    let mut book = format!(r#"<workbook xmlns="{SHEET_NS}" xmlns:r="{OFFICE_REL}"><sheets>"#);
    let mut rels = format!(
        r#"<Relationships xmlns="{PACKAGE_REL}"><Relationship Id="style" Type="{OFFICE_REL}/styles" Target="styles.xml"/>"#
    );
    for (index, sheet) in workbook_sheets(project).into_iter().enumerate() {
        let i = index + 1;
        write!(types,r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{MIME}.worksheet+xml"/>"#).unwrap();
        write!(
            book,
            r#"<sheet name="{}" sheetId="{i}" r:id="sheet{i}"/>"#,
            sheet.name
        )
        .unwrap();
        write!(rels,r#"<Relationship Id="sheet{i}" Type="{OFFICE_REL}/worksheet" Target="worksheets/sheet{i}.xml"/>"#).unwrap();
        entries.push((format!("xl/worksheets/sheet{i}.xml"), sheet.xml()?));
    }
    entries.push(("[Content_Types].xml".into(), types + "</Types>"));
    entries.push(("xl/workbook.xml".into(), book + "</sheets></workbook>"));
    entries.push((
        "xl/_rels/workbook.xml.rels".into(),
        rels + "</Relationships>",
    ));
    entries.push(("_rels/.rels".into(),format!(r#"<Relationships xmlns="{PACKAGE_REL}"><Relationship Id="book" Type="{OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#)));
    entries.push(("xl/styles.xml".into(),format!(r#"<styleSheet xmlns="{SHEET_NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF36635C"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#)));
    zip(entries)
}

#[cfg(test)]
#[path = "export_tests.rs"]
mod tests;
