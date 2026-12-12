import { icon, esc, safeColor, button, tool, options, checked, dataChecks } from './ui.js';
import { palette, uid, blankProcess, newNode, newEdge } from './seed.js';
import { removeEntity, applyNode, attachPayload } from './editing.js';
import { notation, notationById } from './bpmn.js';
import { passportMarkup, setupPassport, readPassport } from './passport.js';

export const kinds = { step: 'Операция', input: 'Вход в процесс', output: 'Выход из процесса' };
const field = (label, control) => `<label class="field">${label}${control}</label>`;
const textInput = (key, value, required = true) =>
  `<input name="${key}" type="text" maxlength="300" value="${esc(value)}" ${required ? 'required' : ''}>`;
const textArea = (key, value, required = false) =>
  `<textarea name="${key}" rows="3" maxlength="16000" ${required ? 'required' : ''}>${esc(value)}</textarea>`;
const colorField = (value, key = 'color', label = 'Цвет') =>
  field(label, `<input type="color" name="${key}" value="${safeColor(value)}">`);
const select = (key, list, value, empty) =>
  `<select name="${key}">${options(list, value, empty)}</select>`;
const entries = (obj) => Object.entries(obj).map(([id, name]) => ({ id, name }));
const nameField = (value) => field('Название', textInput('name', value));
const value = (form, key) => String(new FormData(form).get(key) ?? '');
function required(form, key) {
  const v = value(form, key).trim();
  if (!v) throw new Error('Введите название или текст.');
  return v;
}

export function makeForms(ctx) {
  const dlg = document.getElementById('dialog'),
    form = document.getElementById('dialogForm');
  const body = document.getElementById('dialogBody'),
    err = document.getElementById('dialogError');
  let onSubmit = null,
    instance = 0;
  function modal(
    title,
    html,
    submit = null,
    { save = 'Сохранить', kicker = '', wide = false, foot = '', onReady } = {},
  ) {
    instance++;
    onSubmit = submit;
    document.getElementById('dialogTitle').textContent = title;
    document.getElementById('dialogKicker').textContent = kicker;
    body.onchange = null;
    body.innerHTML = html;
    err.hidden = true;
    err.textContent = '';
    dlg.classList.toggle('wide', wide);
    document.getElementById('dialogFoot').innerHTML =
      foot ||
      (submit
        ? button('close-dialog', 'Отмена', 'x', 'flat') +
          `<button type="submit" class="btn primary">${esc(save)}</button>`
        : button('close-dialog', 'Закрыть', 'check'));
    if (!dlg.open) dlg.showModal();
    body.scrollTop = 0;
    onReady?.(form);
    queueMicrotask(() => {
      if (dlg.open)
        (
          body.querySelector('input:not([type=checkbox]):not([type=color]),textarea,select') ||
          form.querySelector('.dialog-head button')
        )?.focus({ preventScroll: true });
    });
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!onSubmit) return;
    const token = instance,
      submitter = event.submitter;
    if (submitter) submitter.disabled = true;
    try {
      const keep = await onSubmit(form);
      if (token === instance && keep !== false) dlg.close();
    } catch (e) {
      if (token === instance && dlg.open) {
        err.textContent = e.message;
        err.hidden = false;
      } else ctx.toast(e.message);
    } finally {
      if (submitter) submitter.disabled = false;
    }
  };
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) {
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        dlg.close();
    }
  });
  function node(id, creation = {}) {
    const p = ctx.project(),
      proc = ctx.proc(),
      pos = creation.position || ctx.position();
    const original = proc.nodes.find((x) => x.id === id),
      type = notationById.get(creation.type),
      source = proc.nodes.find((x) => x.id === creation.sourceId),
      n =
        original ||
        newNode(type?.name || '', Math.round(pos.x - 111), Math.round(pos.y - (type ? 32 : 60)));
    if (!original && type) {
      n.bpmnType = type.id;
      if (type.id === 'start') n.kind = 'input';
      if (type.id === 'end') n.kind = 'output';
      if (source) {
        n.inputs = [...source.outputs];
        n.section = source.section;
      }
    }
    const shapeList = entries({ rect: 'Прямоугольник', round: 'Скруглённый', cut: 'Со срезом' });
    const html =
      nameField(n.name) +
      `<div class="form-grid">${field('Тип блока', select('kind', entries(kinds), n.kind))}${field('Раздел', select('section', proc.sections, n.section, 'Без раздела'))}</div>
      <div class="form-grid"><div><b class="field-title">Входные данные</b>${dataChecks(p.datasets, n.inputs, 'inputs')}</div><div><b class="field-title">Выходные данные</b>${dataChecks(p.datasets, n.outputs, 'outputs')}</div></div>
      ${field('Преобразование данных', textArea('transformation', n.transformation))}
      <details ${n.rules ? 'open' : ''}><summary>Зависимости выходов от входов</summary>
      <div class="rules"><label><input name="manual" type="checkbox" ${n.rules ? 'checked' : ''}> Задать зависимости для каждого выхода</label>
      <p class="field-note">По умолчанию каждый выход зависит от всех входов блока.</p><div id="rulesBox"></div></div></details>
      <details><summary>Внешние входы и константы</summary><div id="endpoints"></div></details>
      <div id="impactNote" aria-live="polite"></div>
      <details><summary>Оформление</summary><div class="form-grid prop">${colorField(n.color, 'color', 'Цвет типа блока')}${colorField(n.fill || '#ffffff', 'fill', 'Заливка блока')}</div>
      ${field('Фигура', select('bpmnType', notation, n.bpmnType, 'Карточка данных'))}
      <div id="cardShape">${field('Форма карточки', select('shape', shapeList, n.shape))}</div></details>`;
    const rules = new Set((n.rules || []).map((r) => JSON.stringify([r.input, r.output])));
    const roles = new Map((n.rules || []).map(r => [JSON.stringify([r.input,r.output]),r.role]));
    const constants = new Set(n.constants || []);
    const suppliers = new Map((n.externalInputs || []).map(e => [e.dataId,e.supplier]));
    modal(
      original ? 'Свойства блока' : type?.name || 'Новый блок',
      html,
      (f) => {
        const data = {
          name: required(f, 'name'),
          kind: value(f, 'kind'),
          section: value(f, 'section'),
          shape: value(f, 'shape'),
          color: value(f, 'color'),
          fill: value(f, 'fill'),
          inputs: checked(f, 'inputs'),
          outputs: checked(f, 'outputs'),
          transformation: value(f, 'transformation'),
        };
        data.constants = data.outputs.filter(id => constants.has(id));
        data.externalInputs = data.inputs.filter(id => suppliers.get(id)?.trim())
          .map(dataId => ({dataId,supplier:suppliers.get(dataId).trim()}));
        if (f.querySelector('#impactNote input')?.checked === false)
          throw new Error('Подтвердите изменения связанных данных.');
        ctx.change(() => {
          if (!original) proc.nodes.push(n);
          if (value(f, 'bpmnType')) data.bpmnType = value(f, 'bpmnType');
          else delete n.bpmnType;
          delete n.rules;
          if (f.elements.manual.checked)
            data.rules = Array.from(rules, (k) => JSON.parse(k)).map(([input, output]) => ({
              input,
              output,
              ...(roles.get(JSON.stringify([input,output])) ? {role:roles.get(JSON.stringify([input,output]))} : {}),
            }));
          applyNode(p, proc, n, data);
          if (!n.constants.length) delete n.constants;
          if (!n.externalInputs.length) delete n.externalInputs;
          if (!original && source) {
            const payload = source.outputs.filter((d) => n.inputs.includes(d));
            proc.edges.push(newEdge(source.id, n.id, payload));
          }
        });
        ctx.select('node', n.id);
      },
      {
        wide: true,
        kicker: proc.name,
        save: original ? 'Сохранить' : 'Добавить блок',
        onReady: (f) => {
          const adjustShape = () => {
            f.querySelector('#cardShape').hidden = !!f.elements.bpmnType.value;
          };
          f.elements.bpmnType.addEventListener('change', adjustShape);
          adjustShape();
          const box = f.querySelector('#rulesBox');
          let activeOutput;
          const draw = () => {
            const ins = new Set(checked(f, 'inputs')),
              outs = new Set(checked(f, 'outputs'));
            const inputs = p.datasets.filter(d => ins.has(d.id)), outputsAll = p.datasets.filter(d => outs.has(d.id));
            f.querySelector('#endpoints').innerHTML = `<p class="field-note">Для внешнего входа заполните поставщика. Для входа из другого блока оставьте поле пустым.</p>
              ${inputs.map(d => field(esc(d.name),`<input data-supplier="${esc(d.id)}" maxlength="300" placeholder="Поставщик или система" value="${esc(suppliers.get(d.id)||'')}">`)).join('')}
              <b class="field-title">Константы</b><p class="field-note">Выбранные выходы не зависят от входов.</p>
              ${dataChecks(outputsAll,[...constants],'constant')}`;
            const losses = [];
            for (const link of [...proc.edges,...p.links]) {
              const from = link.fromNode ?? link.from, to = link.toNode ?? link.to;
              if (from !== n.id && to !== n.id) continue;
              const cut = link.data.filter(id => (from===n.id && (!outs.has(id) || (link.fromNode && value(f,'kind')!=='output'))) ||
                (to===n.id && (!ins.has(id) || (link.toNode && value(f,'kind')!=='input'))));
              if (!cut.length) continue;
              const other = p.processes.flatMap(p=>p.nodes).find(x=>x.id===(from===n.id ? to : from));
              losses.push(esc(other?.name || 'Свободный конец')+' · '+cut.map(id=>esc(p.datasets.find(d=>d.id===id)?.name)).join(', '));
            }
            f.querySelector('#impactNote').innerHTML = losses.length ? `<div class="issue-note"><b>Будет прекращена передача данных</b><p>${losses.join('<br>')}</p><label><input type="checkbox" required> Подтверждаю удаление этих связей</label></div>` : '';
            for (const id of constants) outs.delete(id);
            box.hidden = !f.elements.manual.checked;
            if (box.hidden) {
              box.replaceChildren();
              return;
            }
            if (!outs.has(activeOutput)) activeOutput = outs.values().next().value;
            if (!ins.size || !outs.size) {
              box.innerHTML = '<p class="muted">Выберите входные и выходные данные.</p>';
              return;
            }
            const outputs = p.datasets.filter((d) => outs.has(d.id));
            box.innerHTML =
              field('Выход для настройки', select('ruleOutput', outputs, activeOutput)) +
              '<b class="field-title">Зависит от входов</b><div class="checklist">' +
              p.datasets
                .filter((d) => ins.has(d.id))
                .map((d) => {
                  const key = JSON.stringify([d.id, activeOutput]);
                  return `<div class="rule-line"><label><input type="checkbox" data-rule="${esc(key)}" ${rules.has(key) ? 'checked' : ''}>${esc(d.name)}</label>
                    <select aria-label="Роль · ${esc(d.name)}" data-role="${esc(key)}" ${rules.has(key)?'':'disabled'}>${options(entries({value:'Значение',filter:'Отбор',key:'Ключ'}),roles.get(key)||'value')}</select></div>`;
                })
                .join('') +
              '</div>';
          };
          f.querySelector('#endpoints').oninput = e => {
            if (e.target.dataset.supplier) suppliers.set(e.target.dataset.supplier,e.target.value);
          };
          body.onchange = (e) => {
            if (e.target.dataset.rule) {
              if (e.target.checked) rules.add(e.target.dataset.rule);
              else rules.delete(e.target.dataset.rule);
              e.target.closest('.rule-line').querySelector('select').disabled = !e.target.checked;
            } else if (e.target.dataset.role) {
              roles.set(e.target.dataset.role,e.target.value);
            } else if (e.target.name === 'constant') {
              if (e.target.checked) constants.add(e.target.value);
              else constants.delete(e.target.value);
              draw();
            } else if (e.target.name === 'ruleOutput') {
              activeOutput = e.target.value;
              draw();
            } else if (['inputs', 'outputs', 'manual','kind'].includes(e.target.name)) draw();
          };
          draw();
        },
      },
    );
  }
  function edge(id, from, to, fromPort, toPort) {
    const proc = ctx.proc(),
      p = ctx.project(),
      old = proc.edges.find((e) => e.id === id);
    const common =
      proc.nodes
        .find((n) => n.id === from)
        ?.outputs.filter((d) => proc.nodes.find((n) => n.id === to)?.inputs.includes(d)) || [];
    const e = old || newEdge(from, to, common, fromPort, toPort),
      styleList = entries({ orthogonal: 'Прямоугольная', straight: 'Прямая', curve: 'Кривая' });
    const ends = ['from', 'to']
      .map((key, i) =>
        field(i ? 'Получатель' : 'Источник', select(key, proc.nodes, e[key], 'Свободный конец')),
      )
      .join('');
    modal(
      old ? 'Свойства стрелки' : 'Новая стрелка',
      `${field('Подпись стрелки', textInput('name', e.name || '', false))}<div class="form-grid">${ends}</div><b class="field-title">Передаваемые данные</b>${dataChecks(p.datasets, e.data)}
      <p class="field-note">Выбранные данные появятся на выходе источника и на входе получателя.</p>
      <label><input type="checkbox" name="controlOnly" ${(e.controlOnly ?? ('sourceId' in e && proc.nodes.some(n=>n.id===e.from && 'bpmnElement' in n) && !e.data.length))?'checked':''}> Только порядок выполнения, без данных</label>
      <div class="form-grid">${field('Маршрут', select('style', styleList, e.style))}${field('Толщина линии', `<input type="number" name="width" min="1" max="10" step="1" required value="${esc(e.width)}">`)}</div>${colorField(e.color)}
      <details ${e.condition ? 'open' : ''}><summary>Условие перехода</summary>${field('Выражение', textArea('condition', e.condition || ''))}</details>`,
      (f) => {
        const fields = {
          from: value(f, 'from') || null,
          to: value(f, 'to') || null,
          data: checked(f, 'data'),
          style: value(f, 'style'),
          color: value(f, 'color'),
          width: Number(value(f, 'width')),
        };
        if (fields.data.length && f.elements.controlOnly.checked)
          throw new Error('Для передачи данных снимите отметку «Только порядок выполнения».');
        fields.controlOnly = f.elements.controlOnly.checked;
        for (const [k, offset] of [
          ['from', -60],
          ['to', 265],
        ]) {
          if (fields[k] && !e[k + 'Port'])
            fields[k + 'Port'] = { side: k === 'from' ? 'right' : 'left', t: 0.5 };
          if (!fields[k] && (e[k] || !e[k + 'Point'])) {
            const n = proc.nodes.find((n) => n.id === e[k]),
              pos = n || ctx.position();
            fields[k + 'Point'] = { x: pos.x + offset, y: pos.y + 52 };
          }
        }
        ctx.change(() => {
          for (const key of ['name', 'condition']) {
            const text = value(f, key).trim();
            if (text) fields[key] = text;
            else delete e[key];
          }
          Object.assign(e, fields);
          if (!old) proc.edges.push(e);
          attachPayload(proc, e);
        });
        ctx.select('edge', e.id);
      },
      { kicker: proc.name, save: old ? 'Сохранить' : 'Соединить' },
    );
  }
  function dataset(id) {
    const p = ctx.project(),
      old = p.datasets.find((d) => d.id === id),
      d = old || { id: uid('data'), name: '', color: palette[p.datasets.length % palette.length] };
    let preview;
    modal(
      old ? 'Свойства данных' : 'Новые данные',
      nameField(d.name) +
        colorField(d.color) + passportMarkup(d) +
        (old ? button('delete-dataset', 'Удалить из каталога', 'trash', 'small danger') : ''),
      (f) => {
        const name = required(f, 'name');
        const props = readPassport(f,preview,d);
        const projected = {...p, datasets:p.datasets.filter(x=>x!==d).concat({...d,...props,name})};
        if (new Blob([JSON.stringify({project:projected,revision:0})]).size > 4*1024*1024-128)
          throw new Error('После импорта модель превысит 4 МиБ. Сократите число строк.');
        ctx.change(() => {
          Object.assign(d,props);
          d.name = name;
          d.color = value(f, 'color');
          if (!old) p.datasets.push(d);
        });
      },
      {
        kicker: 'Каталог данных',
        wide: true,
        onReady: (f) => {
          preview = setupPassport(f,d);
          const del = f.querySelector('[data-action="delete-dataset"]');
          if (del) del.onclick = () => confirmRemove('dataset', d.id, d.name);
        },
      },
    );
  }
  function process(id) {
    const p = ctx.project(),
      old = p.processes.find((x) => x.id === id);
    modal(
      old ? 'Свойства процесса' : 'Новый процесс',
      nameField(old?.name || '') +
        (old && p.processes.length > 1
          ? button('delete-process', 'Удалить процесс', 'trash', 'small danger')
          : ''),
      (f) => {
        const name = required(f, 'name'),
          proc = old || blankProcess(name);
        ctx.change(() => {
          proc.name = name;
          if (!old) p.processes.push(proc);
        });
        ctx.switchProcess(proc.id);
      },
      {
        kicker: p.name,
        onReady: (f) => {
          const del = f.querySelector('[data-action="delete-process"]');
          if (del) del.onclick = () => confirmRemove('process', old.id, old.name);
        },
      },
    );
  }
  function section(id) {
    const proc = ctx.proc(),
      old = proc.sections.find((x) => x.id === id),
      s = old || { id: uid('section'), name: '', color: '#8a82c5' };
    const nodes = proc.nodes.map((n) => ({ ...n, color: n.color }));
    modal(
      old ? 'Свойства раздела' : 'Новый раздел',
      nameField(s.name) +
        colorField(s.color) +
        '<b class="field-title">Блоки раздела</b>' +
        dataChecks(
          nodes,
          nodes.filter((n) => n.section === s.id).map((n) => n.id),
          'members',
        ) +
        (old ? button('remove-section', 'Удалить раздел', 'trash', 'small danger') : ''),
      (f) => {
        const name = required(f, 'name'),
          members = checked(f, 'members');
        ctx.change(() => {
          s.name = name;
          s.color = value(f, 'color');
          if (!old) proc.sections.push(s);
          for (const n of proc.nodes) {
            if (members.includes(n.id)) n.section = s.id;
            else if (n.section === s.id) n.section = '';
          }
        });
        ctx.select('section', s.id);
      },
      {
        kicker: proc.name,
        onReady: (f) => {
          const del = f.querySelector('[data-action="remove-section"]');
          if (del) del.onclick = () => confirmRemove('section', s.id, s.name);
        },
      },
    );
  }
  function note(id) {
    const proc = ctx.proc(),
      old = proc.notes.find((x) => x.id === id),
      pos = ctx.position(),
      n = old || { id: uid('note'), text: '', x: pos.x, y: pos.y, style: 'text' };
    modal(
      old ? 'Редактирование надписи' : 'Новая надпись',
      field('Текст на схеме', textArea('text', n.text, true)) +
        '<div class="form-grid">' +
        field(
          'Оформление',
          select(
            'style',
            entries({ text: 'Свободная надпись', note: 'Заметка в рамке' }),
            n.style || 'note',
          ),
        ) +
        colorField(n.color || '#354251', 'color', 'Цвет текста') +
        '</div>',
      (f) => {
        const text = required(f, 'text');
        ctx.change(() => {
          n.text = text;
          n.style = value(f, 'style');
          n.color = value(f, 'color');
          if (!old) proc.notes.push(n);
        });
        ctx.select('note', n.id);
      },
      { kicker: proc.name },
    );
  }
  function confirmRemove(kind, id, name) {
    const detail =
      {
        node: 'Также будут удалены стрелки и переходы этого блока.',
        process: 'Будут удалены его блоки, стрелки, надписи и переходы в другие процессы.',
        dataset: 'Данные будут исключены из блоков, стрелок, правил и переходов.',
        section: 'Блоки раздела останутся в процессе.',
      }[kind] || 'Действие можно отменить в редакторе.';
    modal(
      'Удалить «' + name + '»?',
      `<p>${detail}</p>`,
      () => {
        const p = ctx.project();
        ctx.change(() => removeEntity(p, ctx.proc(), kind, id));
        if (kind === 'process') ctx.switchProcess(p.processes[0].id);
        else ctx.select(null, null);
      },
      { save: 'Удалить' },
    );
  }
  function links() {
    const p = ctx.project(),
      records = p.links
        .map((l) => {
          const source = p.processes.find((x) => x.id === l.fromProcess),
            target = p.processes.find((x) => x.id === l.toProcess);
          const summary = [
            source?.nodes.find((n) => n.id === l.fromNode)?.name,
            target?.nodes.find((n) => n.id === l.toNode)?.name,
          ].join(' → ');
          return `<div class="list-item"><div><strong>${esc(source?.name)} → ${esc(target?.name)}</strong><small class="muted">${esc(summary)}</small></div><div class="row-buttons"><button type="button" class="iconbtn" data-link-edit="${esc(l.id)}" title="Изменить">${icon('edit')}</button><button type="button" class="iconbtn" data-link-remove="${esc(l.id)}" title="Разъединить">${icon('x')}</button></div></div>`;
        })
        .join('');
    modal(
      'Связи процессов',
      `<p class="field-note">Соедините выход одного процесса со входом другого, чтобы проследить данные через границу процессов.</p>${records || '<p class="muted">Переходов пока нет.</p>'}`,
      null,
      {
        wide: true,
        kicker: p.name,
        foot: button('new-link', 'Соединить процессы', 'link', 'primary'),
        onReady: () => {
          form.querySelector('[data-action="new-link"]').onclick = () => editLink();
          for (const b of body.querySelectorAll('[data-link-edit]'))
            b.onclick = () => editLink(b.dataset.linkEdit);
          for (const b of body.querySelectorAll('[data-link-remove]'))
            b.onclick = () => confirmRemove('link', b.dataset.linkRemove, 'Связь процессов');
        },
      },
    );
  }
  function editLink(id) {
    const p = ctx.project(),
      old = p.links.find((l) => l.id === id),
      proc = ctx.proc();
    const end = (kind, side, title) =>
      field(
        title,
        select(
          side + 'Process',
          p.processes,
          old?.[side + 'Process'] ||
            (side === 'from' ? proc.id : p.processes.find((x) => x.id !== proc.id)?.id),
        ),
      ) + field(kinds[kind], `<select name="${side}Node"></select>`);
    modal(
      old ? 'Переход между процессами' : 'Соединить процессы',
      `<div class="form-grid"><div>${end('output', 'from', 'Исходный процесс')}</div><div>${end('input', 'to', 'Целевой процесс')}</div></div><b class="field-title">Передаваемые данные</b>${dataChecks(p.datasets, old?.data || [])}<p class="field-note">Переход добавит выбранные данные в интерфейсы обоих граничных блоков.</p>`,
      (f) => {
        const l = {
          id: old?.id || uid('link'),
          fromProcess: value(f, 'fromProcess'),
          fromNode: value(f, 'fromNode'),
          toProcess: value(f, 'toProcess'),
          toNode: value(f, 'toNode'),
          data: checked(f, 'data'),
        };
        if (l.fromProcess === l.toProcess) throw new Error('Выберите два разных процесса.');
        if (!l.fromNode || !l.toNode)
          throw new Error('Создайте выходной блок в исходном процессе и входной в целевом.');
        ctx.change(() => {
          if (old) Object.assign(old, l);
          else p.links.push(l);
          const all = p.processes.flatMap((x) => x.nodes);
          attachPayload({ nodes: all }, { from: l.fromNode, to: l.toNode, data: l.data });
        });
        links();
        return false;
      },
      {
        wide: true,
        save: 'Соединить',
        onReady: (f) => {
          for (const [side, kind] of [
            ['from', 'output'],
            ['to', 'input'],
          ]) {
            const procField = f.elements[side + 'Process'],
              nodeField = f.elements[side + 'Node'];
            const draw = () => {
              const nodes =
                p.processes
                  .find((x) => x.id === procField.value)
                  ?.nodes.filter((n) => n.kind === kind) || [];
              nodeField.innerHTML = options(
                nodes,
                old?.[side + 'Node'],
                nodes.length ? undefined : 'Нет подходящего блока',
              );
            };
            procField.onchange = draw;
            draw();
          }
        },
      },
    );
  }
  function project() {
    const p = ctx.project();
    modal('Свойства проекта', nameField(p.name), (f) => {
      const name = required(f, 'name');
      ctx.change(() => {
        p.name = name;
      });
    });
  }
  function edit(kind, id) {
    ({ node, edge, note, section, dataset, process, link: editLink, project })[kind]?.(id);
  }
  dlg.addEventListener('close', () => {
    body.onchange = null;
  });
  return { modal, edit, node, edge, dataset, process, section, note, links, confirmRemove, project };
}
