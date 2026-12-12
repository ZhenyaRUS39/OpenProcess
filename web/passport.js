import {esc, options} from './ui.js';

const fields = {
  valueType:'Тип значения',unit:'Единица измерения',period:'Период',grain:'Что означает одна строка',
  owner:'Владелец',source:'Файл или система',sourceVersion:'Редакция источника',
  sheet:'Лист',column:'Столбец значения',keyField:'Ключ записи',
};
export function passportMarkup(d) {
  return `<div class="form-grid passport">${Object.entries(fields).map(([k,title])=>
    `<label class="field">${title}<input type="text" maxlength="300" name="${k}" value="${esc(d[k]||'')}"></label>`).join('')}</div>
    <details class="source-preview"><summary>Прочитать CSV или Excel</summary>
    <p class="field-note">Первая строка содержит заголовки. Файл обрабатывается в браузере. В проект попадут выбранные реквизиты и только явно отмеченные строки.</p>
    <input id="sourceFile" type="file" accept=".xlsx,.csv,.tsv"><div id="sourcePreview" aria-live="polite"></div></details>`;
}

export function parseDelimited(content) {
  const text = content.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const header = text.split('\n')[0].replace(/"(?:[^"]|"")*"/g,'');
  const sep = ['\t',';',','].sort((a,b)=>header.split(b).length-header.split(a).length)[0];
  const rows = [];
  let row = [], value = '', quoted = false, line=1, first=1;
  for (let i=0;i<=text.length;i++) {
    const c=text[i] ?? '\n';
    if(c==='"') {
      if(quoted && text[i+1]==='"') { value+='"'; i++; }
      else quoted=!quoted;
    } else if (!quoted && (c===sep || c==='\n')) {
      row.push(value.trim());
      value='';
      if(row.length>512) throw Error('Более 512 колонок.');
      if(c==='\n') {
        if(row.some(Boolean)) rows.push({line:first,cells:row});
        row=[]; first=line+1;
        if(rows.length>5001) throw Error('Выберите не более 5 000 строк данных.');
      }
    } else value+=c;
    if(c==='\n') line++;
  }
  if(quoted) throw Error('В файле есть незакрытая кавычка.');
  return rows;
}

// Read only workbook metadata, shared strings and the selected worksheet. Never evaluate formulas.
async function workbook(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  const u16=i=>view.getUint16(i,true), u32=i=>view.getUint32(i,true);
  const decoder=new TextDecoder(), entries=new Map();
  let end=bytes.length-22;
  while(end>=0 && u32(end)!==0x06054b50) end--;
  if(end<0) throw Error('Нужна книга Excel в формате XLSX.');
  let offset=u32(end+16);
  for(let i=0;i<u16(end+10);i++) {
    if(u32(offset)!==0x02014b50) throw Error('Неверная структура XLSX.');
    const size=u16(offset+28);
    const name=decoder.decode(bytes.subarray(offset+46,offset+46+size));
    entries.set(name,{at:u32(offset+42),length:u32(offset+20),method:u16(offset+10)});
    offset+=46+size+u16(offset+30)+u16(offset+32);
  }
  async function xml(name) {
    const e=entries.get(name);
    if(!e || ![0,8].includes(e.method)) throw Error('Не удалось прочитать '+name);
    const start=e.at+30+u16(e.at+26)+u16(e.at+28);
    let stream=file.slice(start,start+e.length).stream();
    if(e.method===8) stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const reader=stream.getReader(), parts=[];
    let length=0;
    for (;;) {
      const {value,done}=await reader.read();
      if(done) break;
      length+=value.length;
      if(length>10*1024*1024) { await reader.cancel(); throw Error('Лист слишком большой для предпросмотра.'); }
      parts.push(value);
    }
    const text=await new Blob(parts).text();
    if(/<!DOCTYPE/i.test(text)) throw Error('Неподдерживаемое содержимое XML.');
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if(doc.querySelector('parsererror')) throw Error('Повреждён XML в книге.');
    return doc;
  }
  const all=(parent,key)=>Array.from(parent.getElementsByTagNameNS('*',key));
  const attr=(n,k)=>n.getAttribute(k);
  const strings=entries.has('xl/sharedStrings.xml') ? all(await xml('xl/sharedStrings.xml'),'si').map(n=>n.textContent) : [];
  const rels=all(await xml('xl/_rels/workbook.xml.rels'),'Relationship');
  return all(await xml('xl/workbook.xml'),'sheet').map(s=>({
    name:attr(s,'name'),
    async read() {
      const rel=rels.find(r=>attr(r,'Id')===attr(s,'r:id'));
      if(!rel) throw Error('Лист недоступен.');
      const path=attr(rel,'Target').replace(/^\/?(xl\/)?/,'xl/');
      const rows=all(await xml(path),'row');
      if(rows.length>5001) throw Error('Выберите лист до 5 000 строк данных.');
      return rows.map((row,i)=>{
        const cells=[];
        for(const c of all(row,'c')) {
          const letters=(attr(c,'r')||'').replace(/[0-9]/g,'');
          const index=letters ? [...letters].reduce((v,x)=>v*26+x.charCodeAt(0)-64,0)-1 : cells.length;
          if(index<0 || index>=512) throw Error('Более 512 колонок.');
          const v=all(c,'v')[0]?.textContent || '';
          const type=attr(c,'t');
          cells[index]=type==='s' ? strings[Number(v)] : type==='inlineStr' ? c.textContent : type==='e' ? '' : v;
        }
        return {cells,line:attr(row,'r')||i+1};
      }).filter(r=>r.cells.some(Boolean));
    }
  }));
}

export function setupPassport(form,d) {
  const input=form.querySelector('#sourceFile'), preview=form.querySelector('#sourcePreview');
  const state={};
  let serial=0;
  const set=(key,val)=>{ form.elements.namedItem(key).value=val||''; };
  input.onchange=async()=>{
    const file=input.files[0], ticket=++serial;
    state.rows=null;
    preview.textContent='';
    if(!file) return;
    try {
      if(file.size>8*1024*1024) throw Error('Размер файла превышает 8 МиБ.');
      const sheets=/\.xlsx$/i.test(file.name) ? await workbook(file) : [{name:'',read:async()=>parseDelimited(await file.text())}];
      if(ticket!==serial || !preview.isConnected) return;
      if(!sheets.length) throw Error('Нет листов для просмотра.');
      preview.innerHTML=`<label class="field" ${sheets[0].name?'':'hidden'}>Лист<select>${options(sheets.map((s,i)=>({name:s.name,id:String(i)})),'0')}</select></label><div class="sheet-data"></div>`;
      const pick=preview.querySelector('select'), area=preview.querySelector('.sheet-data');
      pick.onchange=async()=>{
        const sheet=sheets[pick.selectedIndex];
        state.rows=null;
        area.textContent='Чтение…';
        try {
          const [head,...rows]=await sheet.read();
          if(!area.isConnected || sheets[pick.selectedIndex]!==sheet) return;
          if(!head || !rows.length) throw Error('Нужны заголовок и хотя бы одна строка данных.');
          const cols=Array.from(head.cells,(name,i)=>({id:String(i),name:name||'Столбец '+(i+1)}));
          area.innerHTML=`<div class="form-grid"><label class="field">Значение<select id="sourceColumn">${options(cols,cols[Math.min(1,cols.length-1)].id)}</select></label><label class="field">Ключ<select id="sourceKey">${options(cols,'0')}</select></label></div>
            <p class="field-note">Строк данных · ${rows.length}. Для формул используются сохранённые значения.</p><div class="op-table"></div>
            ${d.calc?.op==='records'?'<label><input type="checkbox" name="copyRecords"> Заменить записи расчёта выбранными строками при сохранении</label>':'<p class="field-note">Чтобы перенести числовые записи в расчёт, задайте правило источника строк в сценарии и вернитесь в паспорт.</p>'}`;
          const key=area.querySelector('#sourceKey'), col=area.querySelector('#sourceColumn');
          const update=()=>{
            set('source',file.name); set('sheet',sheet.name); set('column',cols[col.selectedIndex].name); set('keyField',cols[key.selectedIndex].name);
            Object.assign(state,{rows,key:key.selectedIndex,col:col.selectedIndex,source:file.name,sheet:sheet.name});
            area.querySelector('.op-table').innerHTML=`<table><thead><tr><th>№</th><th>Ключ</th><th>Значение</th></tr></thead><tbody>${rows.slice(0,6).map(r=>`<tr><td>${esc(r.line)}</td><td>${esc(r.cells[state.key])}</td><td>${esc(r.cells[state.col])}</td></tr>`).join('')}</tbody></table>`;
          };
          key.onchange=col.onchange=update;
          update();
        } catch(err) { if(sheets[pick.selectedIndex]===sheet) area.textContent=err.message; }
      };
      await pick.onchange();
    } catch(err) { if(ticket===serial) preview.textContent=err.message; }
  };
  return state;
}

export function readPassport(form,state,d) {
  const result={};
  for(const key of Object.keys(fields)) {
    const value=form.elements.namedItem(key).value.trim();
    if(value || key in d) result[key]=value;
  }
  if(form.elements.namedItem('copyRecords')?.checked && state.rows) {
    const rows=state.rows.map(r=>{
      const key=String(r.cells[state.key]||'').trim(),raw=String(r.cells[state.col]||'').replace(/\s/g,'').replace(',','.');
      if(!key || !raw || !Number.isFinite(Number(raw))) throw Error('Проверьте ключ и число в строке '+r.line+'.');
      return {key,value:Number(raw),source:[state.source,state.sheet,'стр. '+r.line,result.sourceVersion].filter(Boolean).join(' · ')};
    });
    result.calc={...d.calc,rows};
  }
  return result;
}
