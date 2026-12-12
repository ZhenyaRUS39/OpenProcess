import { Diagram } from './canvas.js';
import { demo } from './seed.js';
import { icon, esc, safeColor, chip, button, tool, options, api, download, plural } from './ui.js';
import { makeForms, kinds } from './forms.js';
import { notationById, paletteMarkup } from './bpmn.js';
import { setupBpmnImport } from './import-bpmn.js';
import { openDiagnostics } from './diagnostics.js';
import { openScenario } from './scenario.js';
import { showEvents } from './events.js';

const $ = (id) => document.getElementById(id);
const state = {
  project: null,
  processId: null,
  selection: null,
  mode: 'select',
  placement: null,
  visibility: Object.create(null),
  trace: null,
  traceView: false,
  traceStart: null,
  traceData: null,
  traceSide: null,
  issues: [],
  direction: 'both',
  traceToken: 0,
  revision: 0,
  version: 0,
  saved: 0,
  busy: false,
  conflict: false,
  error: '',
  undo: [],
  redo: [],
  status: {},
  zoom: 1,
};
const proc = () =>
  state.project?.processes.find((p) => p.id === state.processId) || state.project?.processes[0];
const getData = (id) => state.project.datasets.find((d) => d.id === id);
const getNode = (id, p = proc()) => p.nodes.find((n) => n.id === id);
const names = { node: 'Блок', edge: 'Стрелка', section: 'Раздел', note: 'Надпись' };
const lists = { node: 'nodes', edge: 'edges', section: 'sections', note: 'notes' };
const selected = () =>
  state.selection && proc()?.[lists[state.selection.kind]]?.find((x) => x.id === state.selection.id);
const ids = (values = []) => values.map(getData).filter(Boolean);
const chips = (values) => ids(values).map(chip).join('') || '<span class="muted">—</span>';
const fields = (values, node, side) => ids(values).map(d =>
  `<button class="inspect-data" data-inspect="${esc(d.id)}" data-node="${esc(node)}" data-side="${side}" title="Проследить · ${esc(d.name)}">${chip(d)}${icon('route',13)}</button>`
).join('') || '<span class="muted">—</span>';
const traceDirections = [
  { id: 'both', name: 'Весь маршрут' },
  { id: 'upstream', name: 'До выбранных данных' },
  { id: 'downstream', name: 'После выбранных данных' },
];
const reportWindows = new WeakMap();
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin) return;
  const report = reportWindows.get(event.source);
  if (!report) return;
  if (event.data === 'openprocess:request-trace')
    event.source.postMessage({ type: 'openprocess:trace', report }, event.origin);
  if (event.data?.type === 'openprocess:jump' && !document.querySelector('dialog[open]')) {
    const { processId, nodeId } = event.data;
    if (!report.processes.some(p => p.id === processId && p.nodes.some(n => n.id === nodeId))) return;
    window.focus();
    visit(processId, nodeId, report.version === state.version && report.revision === state.revision);
    if (report.revision !== state.revision || report.version !== state.version)
      toast('Проект изменился с момента открытия отчёта. Постройте маршрут заново.');
  }
});
const counts = (p) => [
  plural(p.nodes.length, ['блок', 'блока', 'блоков']),
  plural(p.edges.length, ['стрелка', 'стрелки', 'стрелок']),
];
let saveTimer, toastTimer, menuAnchor, paletteContext;
function toast(msg) {
  clearTimeout(toastTimer);
  $('toast').textContent = msg;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4200);
}
const diagram = new Diagram($('canvas'), {
  inspect: inspectData,
  issue: (id) => checkProject(id).catch(e => toast(e.message)),
  select,
  selectNodes: (ids) => setSelection(nodeSelection(ids)),
  edit: (k, id) => forms.edit(k, id),
  change,
  place: (position) => {
    const placement = state.placement;
    if (state.mode !== 'place' || !placement) return;
    state.mode = 'select';
    state.placement = null;
    renderTools();
    renderDiagram();
    forms.node(null, { ...placement, position });
  },
  connect: (a, b, ap, bp) => forms.edge(null, a, b, ap, bp),
  zoom: (k) => {
    state.zoom = k;
    if ($('zoomValue')) $('zoomValue').textContent = Math.round(k * 100) + '%';
  },
});
const forms = makeForms({
  project: () => state.project,
  proc,
  position: () => diagram.position(),
  change,
  select,
  switchProcess,
  toast,
});
const historyLimit = 40;
function snapshot() {
  return JSON.stringify(state.project);
}
function changed({ preserveTrace = false } = {}) {
  state.version++;
  state.error = '';
  if (!preserveTrace) {
    state.trace = null;
    state.traceToken++;
    refreshIssues();
  }
  if (!proc()) return;
  state.processId = proc().id;
  if (state.selection?.kind === 'nodes')
    state.selection = nodeSelection(state.selection.ids.filter(id => getNode(id)));
  else if (!selected()) state.selection = null;
  render();
  clearTimeout(saveTimer);
  if (!state.conflict) saveTimer = setTimeout(save, 320);
}
function change(edit, options) {
  if (!state.project) return;
  const before = snapshot();
  try {
    edit();
  } catch (e) {
    state.project = JSON.parse(before);
    render();
    throw e;
  }
  if (before === snapshot()) return;
  const wiki = state.project.wiki;
  if (wiki && !options?.preserveTrace && wiki.generatedAt === JSON.parse(before).wiki?.generatedAt)
    wiki.stale = true;
  state.undo.push(before);
  if (state.undo.length > historyLimit) state.undo.shift();
  state.redo = [];
  changed(options);
}
function historyMove(back) {
  const source = back ? state.undo : state.redo,
    target = back ? state.redo : state.undo;
  if (!source.length) return;
  target.push(snapshot());
  state.project = JSON.parse(source.pop());
  changed();
}
async function save() {
  if (state.busy || state.conflict || state.saved === state.version || !state.project) return;
  state.busy = true;
  state.error = '';
  renderStatus();
  const v = state.version;
  try {
    const res = await api('project', { project: state.project, revision: state.revision }, 'PUT');
    state.revision = res.revision;
    state.saved = v;
  } catch (e) {
    state.error = e.message;
    state.conflict = e.status === 409;
    toast(
      state.conflict ? 'Проект изменён в другой вкладке. Откройте состояние сохранения.' : state.error,
    );
  } finally {
    state.busy = false;
    renderStatus();
    if (!state.error && state.saved !== state.version) queueMicrotask(save);
  }
}
function accept(remote, reset = true) {
  state.project = remote.project;
  state.revision = remote.revision;
  state.saved = state.version;
  state.error = '';
  state.conflict = false;
  state.trace = null;
  state.traceToken++;
  refreshIssues();
  if (reset) {
    state.selection = null;
    state.undo = [];
    state.redo = [];
  }
  state.processId = proc().id;
  render();
}
function select(kind, id) {
  setSelection(kind && id ? { kind, id } : null);
}
function nodeSelection(ids) {
  if (!ids.length) return null;
  return ids.length === 1 ? { kind: 'node', id: ids[0] } : { kind: 'nodes', ids };
}
function setSelection(selection) {
  state.selection = selection;
  if (selection && !state.traceView) render();
  else {
    renderPanel();
    renderDiagram();
  }
}
function switchProcess(id, keepTrace = false) {
  if (!state.project.processes.some((p) => p.id === id)) return;
  state.processId = id;
  state.selection = null;
  state.mode = 'select';
  state.placement = null;
  if (!keepTrace) {
    state.trace = null;
    state.traceView = false;
    state.traceStart = null;
    state.traceData = null;
    state.traceSide = null;
    state.traceToken++;
  }
  document.body.classList.remove('mobile-open');
  render();
}
function renderSidebar() {
  const p = state.project,
    visible = { show: ['eye', 'Показаны'], dim: ['dim', 'Приглушены'], hide: ['hide', 'Скрыты'] };
  $('nav').innerHTML =
    `<div class="sidebar-title"><h2>Обозреватель</h2>${tool('toggle-nav', 'Свернуть панель', 'panel')}</div><div class="sidebar-body">
    <section class="side-group"><div class="side-head">Процессы <span class="count">${p.processes.length}</span>${tool('add-process', 'Новый процесс', 'plus')}</div>
    ${p.processes.map((x) => `<button class="nav-row ${x.id === proc().id ? 'current' : ''}" aria-current="${x.id === proc().id ? 'page' : 'false'}" data-process="${esc(x.id)}">${icon('flow', 16)}<span>${esc(x.name)}</span></button>`).join('')}
    <button class="nav-row secondary" data-action="links">${icon('link', 15)}Связи процессов</button></section><hr>
    <section class="side-group"><div class="side-head">Данные <span class="count">${p.datasets.length}</span>${tool('add-data', 'Добавить данные', 'plus')}</div>
    ${p.datasets
      .map((d) => {
        const v = state.visibility[d.id] || 'show';
        return `<div class="data-row ${v}"><i class="swatch" style="--sw:${safeColor(d.color)}"></i><button class="data-name" data-inspect="${esc(d.id)}" title="${esc(d.name)} · Проследить данные">${esc(d.name)}</button><button class="iconbtn" data-data="${esc(d.id)}" title="Паспорт данных" aria-label="Паспорт · ${esc(d.name)}">${icon('edit',14)}</button><button class="iconbtn" data-visible="${esc(d.id)}" title="${visible[v][1]} · изменить видимость" aria-label="${esc(d.name)}. ${visible[v][1]}. Изменить видимость">${icon(visible[v][0], 14)}</button></div>`;
      })
      .join('')}</section>
    </div><div class="sidebar-bottom"><button class="nav-row" data-action="examples">${icon('folder', 16)}Примеры проектов</button><button class="nav-row" data-action="network-settings">${icon('server', 16)}Сеть и агенты</button><button class="nav-row" data-action="help">${icon('help', 16)}Управление схемой</button></div>`;
}
function renderHeader() {
  const p = proc();
  $('projectName').innerHTML =
    icon('folder', 17) + '<span>' + esc(state.project.name) + '</span>' + icon('down', 13);
  $('topActions').innerHTML =
    button('import-bpmn', 'Импорт BPMN', 'upload') +
    button('wiki', 'Wiki', 'wiki') +
    button('export', 'Экспорт', 'export', 'primary');
  $('processHeader').innerHTML =
    `<div class="process-title-line"><div class="inline-header">${tool('toggle-nav', 'Обозреватель', 'panel', 'mobile-nav')}<h1>${esc(p.name)}</h1></div>
  <div class="title-buttons">${button('layout', 'Автовыравнивание', 'layout', 'small')}${tool('process-menu', 'Настройки процесса', 'dots')}</div></div>
  <div class="statline">${counts(p).map(esc).join('<i class="bullet"></i>')}<i class="bullet"></i>${plural(p.sections.length, ['раздел', 'раздела', 'разделов'])}</div>
  <div class="header-tabs"><button class="tab ${state.traceView ? '' : 'active'}" data-action="diagram">${icon('flow', 15)}Схема процесса</button>
  <button class="tab ${state.traceView ? 'active' : ''}" data-action="trace">${icon('route', 15)}Трассировка данных</button>
  <button class="tab" data-action="diagnostics">${icon('check',15)}Проверка <span id="issueCount"></span></button>
  <button class="tab" data-action="project-scenario">${icon('sliders',15)}Сценарий</button>
  <button class="tab" data-action="events">${icon('table',15)}Журнал событий</button></div>`;
  updateIssueCount();
  document.title = p.name + ' · OpenProcess';
}
function renderTools() {
  $('toolbar').innerHTML =
    [
      ['select', 'Выбор (V). Shift + щелчок или рамка для выбора нескольких блоков', 'cursor'],
      ['pan', 'Перемещение (H)', 'hand'],
      ['connect', 'Соединить блоки (C)', 'connect'],
    ]
      .map(([key, label, glyph]) =>
        tool('mode-' + key, label, glyph, state.mode === key ? 'active' : ''),
      )
      .join('') +
    '<span class="divider"></span>' +
    button('add-node', 'Блок', 'plus') +
    tool('add-more', 'Добавить элемент', 'down') +
    '<span class="divider"></span>' +
    button('bpmn-palette', 'Палитра BPMN', 'layers', state.mode === 'place' ? 'active' : '') +
    '<span class="divider"></span>' +
    tool('undo', 'Отменить (Ctrl+Z)', 'undo') +
    tool('redo', 'Повторить (Ctrl+Y)', 'redo');
  $('toolbar').querySelector('[data-action=undo]').disabled = !state.undo.length;
  $('toolbar').querySelector('[data-action=redo]').disabled = !state.redo.length;
  $('zoomTools').innerHTML =
    tool('zoom-out', 'Уменьшить', 'minus') +
    `<span id="zoomValue">${Math.round(state.zoom * 100)}%</span>` +
    tool('zoom-in', 'Увеличить', 'plus') +
    '<span class="divider"></span>' +
    tool('fit', 'Вся схема (F)', 'fit');
  $('canvasHint').hidden = !['connect', 'place'].includes(state.mode);
  $('canvasHint').textContent =
    state.mode === 'place'
      ? 'Укажите место на схеме для элемента «' +
        notationById.get(state.placement?.type)?.name +
        '». Esc — отмена'
      : 'Выберите блок-источник, затем блок-получатель';
  $('blankHint').hidden = state.mode === 'place' || !!(proc().nodes.length || proc().notes.length);
  $('blankHint').innerHTML =
    '<p>В этом процессе пока нет блоков</p>' +
    button('add-node', 'Добавить первый блок', 'plus', 'primary');
}
function renderStatus() {
  const dirty = state.saved !== state.version,
    problem = !!state.error;
  const msg = state.conflict
    ? 'Конфликт версий'
    : problem
      ? 'Не удалось сохранить'
      : state.busy
        ? 'Сохранение…'
        : dirty
          ? 'Есть изменения'
          : 'Сохранено';
  $('statusbar').innerHTML =
    `<button class="save-status ${problem ? 'warn' : ''}" data-action="save-status"><i class="status-dot"></i>${msg}</button><span class="right-status">${icon('server', 13)}Локальный сервер</span>`;
}
let issueSerial = 0, issueTimer, issueRequest;
const activeIssues = () => state.issues.filter(i => !i.confirmed && i.level !== 'info');
function updateIssueCount() {
  if (!$('issueCount')) return;
  $('issueCount').textContent = state.issuesError ? '!' : String(activeIssues().length || '');
  $('issueCount').title = state.issuesError || 'Замечания по всему проекту';
}
function refreshIssues() {
  issueSerial++;
  state.issues = [];
  state.issuesError = '';
  issueRequest = null;
  clearTimeout(issueTimer);
  issueTimer = setTimeout(() => ensureIssues().catch(() => {}), 400);
}
function ensureIssues() {
  if (issueRequest) return issueRequest;
  const serial = issueSerial;
  issueRequest = api('diagnostics', {project:state.project}).then(({issues,totals}) => {
    if (serial !== issueSerial) return;
    state.issues = issues;
    state.totals = totals;
    state.issuesError = '';
    updateIssueCount();
    diagram.updateIssues(issueMap());
  }).catch(err => {
    if (serial === issueSerial) {
      issueRequest = null;
      state.issuesError = err.message;
      updateIssueCount();
    }
    throw err;
  });
  return issueRequest;
}
function visit(processId,nodeId,keepTrace = false) {
  const process = state.project.processes.find(p => p.id === processId);
  if (!process?.nodes.some(n => n.id === nodeId)) return toast('Блок больше не существует.');
  switchProcess(processId,keepTrace);
  select('node',nodeId);
  diagram.centerOn(nodeId);
}
async function checkProject(focusId) {
  const serial = issueSerial;
  await ensureIssues();
  if (serial !== issueSerial || document.querySelector('dialog[open]')) return;
  return openDiagnostics({project:state.project, issues:state.issues, totals:state.totals, focusId, change, visit, toast,
    edit: (p,n) => { visit(p,n); forms.node(n); },
    editEdge: (p,e) => { switchProcess(p); select('edge',e); forms.edge(e); },
    editLink: id => forms.edit('link',id),
    editDataset: id => forms.dataset(id),
  });
}
function scenario(nodeId,dataId) {
  const {project,version,revision} = state;
  return openScenario({project, revision, nodeId, dataId, change, toast,
    isCurrent: () => state.project === project && state.version === version});
}
function inspectData(dataId,nodeId,side,edgeId) {
  const edge = edgeId && proc().edges.find(e => e.id === edgeId);
  const list = ids(edge?.data || [dataId]);
  if (!list.length) return;
  const locations = list.flatMap(d => state.project.processes.flatMap(p => p.nodes.flatMap(n =>
    ['outputs','inputs'].filter(k => n[k].includes(d.id) && (!edge ||
      (k === 'outputs' ? n.id === edge.from : n.id === edge.to)))
      .map(k => ({p,n,k,d})))));
  if (!locations.length) return forms.dataset(list[0].id);
  const initial = locations.findIndex(l => l.n.id === nodeId && l.k === side && l.d.id === dataId);
  const groups = locations.map(({p,n,k,d},i) => ({
    id:String(i), name:(list.length>1 ? d.name+' · ' : '')+p.name+' / '+n.name+' · '+(k==='outputs'?'Выход':'Вход'),
  }));
  forms.modal(list.length>1 ? 'Данные на стрелке' : list[0].name,
    `<label class="field">Место в процессе<select id="dataLocation">${options(groups,String(Math.max(0, initial)))}</select></label>
    <div id="fieldContext"></div>
    <div class="data-actions">${button('upstream','Откуда поступило','undo')}${button('downstream','Где используется','arrow')}${button('simulate','Что изменится','sliders','primary')}</div>`,
    null, {kicker:'Анализ показателя',wide:true,
      foot:button('passport','Паспорт данных','db')+button('locate','Показать на схеме','flow'),
      onReady(form) {
        const choice = $('dataLocation');
        const current = () => locations[choice.selectedIndex];
        const show = () => {
          const {n,d,k,p} = current();
          const meta = [d.unit,d.period,d.source,d.sheet,d.column,d.owner].filter(Boolean);
          $('fieldContext').innerHTML = `<div class="data-context">${chip(d)}
            <small>${esc(p.name)} · ${k==='inputs'?'Вход':'Выход'}</small><strong>${esc(n.name)}</strong>
            <p>${esc(n.transformation || 'Преобразование не описано')}</p>
            ${meta.length ? '<small>'+esc(meta.join(' · '))+'</small>' : ''}</div>`;
        };
        choice.onchange = show;
        show();
        for (const btn of form.querySelectorAll('.data-actions button, #dialogFoot button')) btn.onclick = async () => {
          const {n,d,k,p} = current(), action = btn.dataset.action;
          $('dialog').close();
          try {
            if (action === 'passport') return forms.dataset(d.id);
            if (action === 'locate') return visit(p.id,n.id);
            if (action === 'simulate') return await scenario(n.id,d.id);
            switchProcess(p.id);
            Object.assign(state,{traceStart:n.id,traceData:d.id,traceSide:k,traceView:true,direction:action});
            render();
            diagram.centerOn(n.id);
            await trace();
          } catch (e) { toast(e.message); }
        };
      }
    });
}
function traceSummary() {
  const t = state.trace;
  const hidden = [...t.used].filter(id => state.visibility[id] === 'hide');
  const count = [...t.payloads.values()].filter(values => values.every(id => state.visibility[id] === 'hide')).length;
  const issues = activeIssues().filter(i => t.nodes.has(i.nodeId) && (!i.dataId || t.used.has(i.dataId)));
  return `<div class="route-status">
    ${t.calculationError ? `<div class="issue-note">${esc(t.calculationError)}</div>` : ''}
    ${hidden.length ? `<div class="issue-note">${t.reveal?'Временно показано':'Фильтр скрывает'} ${count?plural(count,['связь','связи','связей']):'часть данных'}. Данные · ${esc(ids(hidden).map(d=>d.name).join(', '))}
    ${button('reveal-route',t.reveal ? 'Вернуть фильтры':'Показать на время','eye','small')}</div>` : ''}
    ${issues.length ? `<button class="issue-note" data-action="diagnostics">${esc(issues[0].message)}<br>Проверить схему →</button>` : ''}
    ${button('scenario','Что изменится','sliders','small')}
  </div>`;
}
function issueMap() {
  const byNode = new Map();
  for (const issue of activeIssues()) {
    if (issue.nodeId && (!byNode.has(issue.nodeId) || issue.level==='error'))
      byNode.set(issue.nodeId,issue);
  }
  return byNode;
}
function renderDiagram() {
  const visibility = Object.assign(Object.create(null), state.visibility);
  if (state.trace?.reveal) for (const id of state.trace.used) delete visibility[id];
  diagram.render(proc(), state.project.datasets, {
    mode: state.mode,
    selection: state.selection,
    visibility,
    issues: issueMap(),
    trace: state.trace,
  });
}
function prop(label, html) {
  return `<div class="prop"><b>${label}</b>${html}</div>`;
}
function panelHead(title) {
  return `<header class="panel-head"><h2>${title}</h2>${tool('close-panel', 'Закрыть панель', 'x')}</header>`;
}
function renderPanel() {
  const panel = $('inspector'),
    s = state.selection,
    item = selected();
  if (state.traceView) {
    panel.hidden = false;
    panel.innerHTML = tracePanel();
    return;
  }
  if (s?.kind === 'nodes') {
    panel.hidden = false;
    panel.innerHTML = panelHead('Группа блоков') +
      '<h3 class="panel-title">' + plural(s.ids.length, ['блок', 'блока', 'блоков']) + '</h3>' +
      '<p class="muted">Потяните за любой выбранный блок, чтобы переместить группу.</p>' +
      prop('В группе', s.ids.map(id => '<p>' + esc(getNode(id).name) + '</p>').join(''));
    return;
  }
  if (!s || !item) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  const type = s.kind,
    title = item.name || item.text || (type === 'edge' ? 'Передача данных' : '');
  let details = '';
  if (type === 'node') {
    details =
      prop('Тип блока', esc(kinds[item.kind])) +
      (item.bpmnType ? prop('Фигура', esc(notationById.get(item.bpmnType)?.name)) : '') +
      prop('Входные данные', '<div class="chip-list">' + fields(item.inputs,item.id,'inputs') + '</div>') +
      prop('Выходные данные', '<div class="chip-list">' + fields(item.outputs,item.id,'outputs') + '</div>') +
      prop('Преобразование', '<p>' + esc(item.transformation || 'Описание пока не заполнено.') + '</p>');
    const section = proc().sections.find((x) => x.id === item.section);
    const child = state.project.processes.find((p) => p.id === item.childProcessId);
    if (child)
      details += prop(
        'Подпроцесс',
        '<button class="btn small" data-process="' +
          esc(child.id) +
          '">' +
          icon('flow', 14) +
          esc(child.name) +
          '</button>',
      );
    if (section) details += prop('Раздел', esc(section.name));
    const links = state.project.links.filter((l) => l.fromNode === item.id || l.toNode === item.id);
    if (links.length)
      details += prop(
        'Связанные процессы',
        links
          .map((l) => {
            const source = l.fromNode !== item.id,
              processId = source ? l.fromProcess : l.toProcess,
              nodeId = source ? l.fromNode : l.toNode;
            return `<button class="btn small" data-jump="${esc(processId)}" data-node="${esc(nodeId)}">${icon('link', 14)}${esc(state.project.processes.find((p) => p.id === processId)?.name)}</button>`;
          })
          .join(''),
      );
  } else if (type === 'edge') {
    details =
      prop('Источник', esc(getNode(item.from)?.name || 'Свободный конец')) +
      prop('Получатель', esc(getNode(item.to)?.name || 'Свободный конец')) +
      (item.condition
        ? prop('Условие перехода', '<p><code>' + esc(item.condition) + '</code></p>')
        : '') +
      prop('Данные', '<div class="chip-list">' + fields(item.data,item.from || item.to || '', item.from ? 'outputs' : 'inputs') + '</div>') +
      prop(
        'Крепление',
        '<p>Потяните за точку на конце стрелки. Отпустите на границе блока для соединения или на поле для отсоединения.</p>',
      );
  } else if (type === 'section')
    details = prop(
      'Блоки',
      proc()
        .nodes.filter((n) => n.section === item.id)
        .map((n) => '<p>' + esc(n.name) + '</p>')
        .join('') || 'Раздел пуст',
    );
  panel.hidden = false;
  panel.innerHTML =
    panelHead(names[type]) +
    `<h3 class="panel-title"><i class="panel-swatch" style="--sw:${safeColor(item.color)}"></i>${esc(title)}</h3>` +
    details +
    '<div class="panel-actions">' +
    button('edit-selection', 'Изменить', 'edit', 'small') +
    tool('delete-selection', 'Удалить', 'trash') +
    '</div>' +
    (type === 'node'
      ? '<div class="node-context">' +
        button('bpmn-append', 'Добавить следующий элемент', 'plus', 'small') +
        button('bpmn-replace', 'Заменить фигуру', 'layers', 'small') +
        button('bpmn-connect', 'Соединить с…', 'connect', 'small') +
        '</div>'
      : '') +
    (type === 'node' && (item.inputs.length || item.outputs.length)
      ? '<div class="prop">' + button('trace', 'Проследить данные', 'route', 'small') + '</div>'
      : '');
}
function tracePanel() {
  const p = state.project,
    starters = p.processes.flatMap((process) =>
      process.nodes.filter((n) => n.inputs.length || n.outputs.length).map((n) => ({ process, n })),
    );
  if (!starters.length)
    return (
      panelHead('Трассировка') +
      '<p class="muted">Укажите входные или выходные данные хотя бы у одного блока.</p>'
    );
  let start =
    starters.find((s) => s.n.id === state.traceStart) ||
    starters.find((s) => s.process.id === proc().id) ||
    starters[0];
  state.traceStart = start.n.id;
  const data = ids([...new Set([...start.n.outputs, ...start.n.inputs])]);
  if (!data.some((d) => d.id === state.traceData)) state.traceData = data[0]?.id;
  const rows = state.trace?.steps.map((s) =>
    `<li class="step-row"><span class="step-index">${s.number}</span><div>
      <small class="muted">${esc(s.processName)}</small>
      <button data-trace-jump="${esc(s.processId)}" data-node="${esc(s.nodeId)}">${esc(s.name)} ${icon('right', 12)}</button>
      <p>${esc(s.transformation)}</p><div>${chips(s.outputs.length ? s.outputs : s.inputs)}</div>
    </div></li>`).join('');
  return (
    panelHead('Трассировка') +
    `<label class="field">Начальный блок<select id="traceStart">${p.processes
      .map(
        (process) =>
          `<optgroup label="${esc(process.name)}">${options(
            starters.filter((s) => s.process === process).map((s) => s.n),
            start.n.id,
          )}</optgroup>`,
      )
      .join('')}</select></label>
    <label class="field">Данные<select id="traceData">${options(data, state.traceData)}</select></label><label class="field">Направление<select id="traceDirection">${options(traceDirections, state.direction)}</select></label>
    ${start.n.inputs.includes(state.traceData) && start.n.outputs.includes(state.traceData) ? `<label class="field">Порт<select id="traceSide">${options([{id:'inputs',name:'Вход'},{id:'outputs',name:'Выход'}],state.traceSide,'Оба порта')}</select></label>` : ''}
    ${button('run-trace', 'Показать маршрут', 'route', 'primary')}
    ${rows ? `${traceSummary()}<div class="trace-result-head"><strong>${plural(state.trace.steps.length, ['шаг', 'шага', 'шагов'])}</strong>
      ${button('trace-report', 'Открыть в отдельном окне', 'external', 'small')}</div><ol class="trace-list">${rows}</ol>` : ''}`
  );
}
function render() {
  if (!state.project) return;
  renderSidebar();
  renderHeader();
  renderTools();
  renderPanel();
  renderDiagram();
  renderStatus();
}
async function trace() {
  const start = state.project.processes.find((p) => p.nodes.some((n) => n.id === state.traceStart));
  if (!start || !state.traceData) return;
  const token = ++state.traceToken;
  const [r] = await Promise.all([api('trace', {
    project: state.project,
    processId: start.id,
    nodeId: state.traceStart,
    dataId: state.traceData,
    direction: state.direction,
    side: state.traceSide || undefined,
    includeValues: state.project.datasets.some(d => d.calc),
  }), ensureIssues().catch(() => {})]);
  if (token !== state.traceToken) return;
  const blocks = new Map(state.project.processes.flatMap(p => p.nodes.map(n => [n.id, { name: n.name, processName: p.name }])));
  const steps = r.steps.map((s, i) => ({ ...s, ...blocks.get(s.nodeId), number: i + 1 }));
  state.trace = { ...r, steps, numbers: new Map(steps.map(s => [s.nodeId, s.number])),
    byNode: new Map(steps.map(s => [s.nodeId, s])),
    used: new Set(steps.flatMap(s => [...s.inputs, ...s.outputs])),
    payloads: new Map([...r.edges, ...r.links].map((id,i) => [id, r.connections[i].data])),
    nodes: new Set(r.nodes), edges: new Set(r.edges), links: new Set(r.links) };
  renderPanel();
  renderDiagram();
}
function closeTrace() {
  state.trace = null;
  state.traceView = false;
  state.traceToken++;
  state.selection = null;
  render();
}
function menu(anchor, items) {
  const m = $('menu');
  m.classList.remove('bpmn-palette');
  m.innerHTML = items
    .map((entry) => (entry ? button(entry[0], entry[1], entry[2], 'flat') : '<hr>'))
    .join('');
  showPopup(anchor);
}
function showPopup(anchor) {
  const m = $('menu');
  menuAnchor = anchor;
  m.hidden = false;
  const r = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight;
  m.style.left = Math.max(6, Math.min(r.left, innerWidth - w - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(r.bottom + 5, innerHeight - h - 6)) + 'px';
  m.querySelector('button')?.focus();
}
function openPalette(anchor, purpose = 'create') {
  if (menuAnchor === anchor && !$('menu').hidden) {
    closeMenu();
    return;
  }
  const node = purpose === 'create' ? null : selected();
  if (purpose !== 'create' && state.selection?.kind !== 'node') return;
  paletteContext = { purpose, processId: proc().id, sourceId: node?.id };
  const m = $('menu');
  m.classList.add('bpmn-palette');
  const title = { create: 'Палитра BPMN', append: 'Следующий элемент', replace: 'Заменить фигуру' }[
    purpose
  ];
  m.innerHTML =
    '<header><h2>' +
    title +
    '</h2>' +
    tool('close-palette', 'Закрыть палитру', 'x') +
    '</header>' +
    paletteMarkup(purpose === 'replace' ? node.bpmnType || 'card' : null, purpose === 'replace');
  showPopup(anchor);
}
function chooseType(type) {
  const ctx = paletteContext;
  closeMenu();
  if (!ctx || ctx.processId !== proc().id) return;
  const source = ctx.sourceId ? getNode(ctx.sourceId) : null;
  if (ctx.purpose !== 'create' && !source) return;
  if (ctx.purpose === 'replace') {
    change(() => {
      if (type === 'card') delete source.bpmnType;
      else source.bpmnType = type;
    });
    return;
  }
  state.placement = { type, sourceId: source?.id };
  state.selection = null;
  state.traceView = false;
  state.trace = null;
  state.traceToken++;
  state.mode = 'place';
  render();
  $('canvas').querySelector('.op-diagram')?.focus({ preventScroll: true });
}
function closeMenu() {
  if (!$('menu').hidden) {
    $('menu').hidden = true;
    menuAnchor?.focus?.();
  }
}
function networkSettings(saved) {
  const urls = saved.lanUrls.length ? saved.lanUrls : [location.origin];
  const links = urls.map(url => '<p><a href="' + esc(url) + '" target="_blank" rel="noreferrer">' + esc(url) + '</a></p>').join('');
  const credentials = saved.token
    ? '<label class="field">Новый токен MCP<input readonly autocomplete="off" value="' + esc(saved.token) +
      '"></label><p class="muted">Скопируйте токен в клиент агента. Он показывается один раз.</p>'
    : '';
  const submit = async form => {
    const next = await api('network-settings', {
      port: Number(form.elements.port.value),
      mcpEnabled: form.elements.mcpEnabled.checked,
      rotateToken: Boolean(form.elements.rotateToken?.checked),
    }, 'PUT');
    networkSettings(next);
    toast('Настройки сети сохранены');
    return false;
  };
  forms.modal('Сеть и агенты',
    prop('Адреса редактора в локальной сети', links) +
    '<fieldset class="ai-fields"' + (saved.canEdit ? '' : ' disabled') + '>' +
    '<label class="field">Порт при запуске<input type="number" name="port" min="1" max="65535" step="1" required value="' + saved.port + '"></label>' +
    '<p class="muted">Сейчас используется порт ' + saved.activePort + '. Новый порт применяется после перезапуска OpenProcess.exe.' +
    (saved.portOverride ? ' Параметр --port в команде запуска имеет приоритет.' : '') + '</p>' +
    '<label class="ai-lock"><input type="checkbox" name="mcpEnabled"' + (saved.mcpEnabled ? ' checked' : '') +
    '> Включить MCP для агентов</label>' +
    '<p class="muted">С токеном агент может читать проект, прослеживать данные и сохранять изменения схемы.</p>' +
    (saved.mcpEnabled && saved.canEdit ? '<label class="ai-lock"><input type="checkbox" name="rotateToken"> Выпустить новый токен взамен текущего</label>' : '') +
    '</fieldset>' + (saved.canEdit ? '' : '<p class="muted">Для изменения настроек откройте эту страницу на компьютере сервера.</p>') +
    (saved.mcpEnabled ? '<label class="field">Адрес MCP · Streamable HTTP<input readonly value="' + esc(urls[0] + '/mcp') + '"></label>' +
      '<p class="muted">Укажите в клиенте заголовок Authorization со значением Bearer и токеном через пробел.</p>' : '') +
    credentials, saved.canEdit ? submit : null, { kicker: 'OpenProcess' });
}

async function wikiSettings() {
  const saved = await api('ai-settings');
  forms.modal(
    'Настройки API',
    `<label class="ai-lock"><input type="checkbox" name="locked" checked> Заблокировать редактирование</label>
     <fieldset class="ai-fields" disabled>
       <label class="field">Адрес API<input name="url" type="url" required maxlength="4096" placeholder="https://…/v1/chat/completions" value="${esc(saved.url)}"></label>
       <label class="field">Модель<input name="model" required maxlength="512" placeholder="Имя модели у провайдера" value="${esc(saved.model)}"></label>
       <label class="field">API-ключ<input name="key" type="password" autocomplete="new-password" maxlength="8192" placeholder="${saved.hasKey ? '********' : 'Необязательно'}"></label>
       ${saved.hasKey ? '<label class="ai-lock"><input type="checkbox" name="removeKey"> Удалить сохранённый ключ</label>' : ''}
     </fieldset>
     <p class="muted" id="aiHint"></p>`,
    async form => {
      const fields = form.elements;
      if (fields.locked.checked) return false;
      const payload = { url: fields.url.value.trim(), model: fields.model.value.trim() };
      if (fields.removeKey?.checked) payload.key = '';
      else if (fields.key.value) payload.key = fields.key.value;
      await api('ai-settings', payload, 'PUT');
      fields.key.value = '';
      toast('Настройки API сохранены');
      if ($('dialog').open && $('aiHint')) await wiki();
      return false;
    },
    {
      kicker: 'Wiki проекта',
      save: 'Сохранить настройки',
      onReady: form => {
        const fields = form.elements;
        const key = fields.key;
        const sync = () => {
          const locked = fields.locked.checked;
          form.querySelector('fieldset').disabled = locked;
          form.querySelector('[type=submit]').disabled = locked;
          if (locked) {
            fields.url.value = saved.url;
            fields.model.value = saved.model;
            key.value = '';
            if (fields.removeKey) fields.removeKey.checked = false;
          }
          key.disabled = Boolean(fields.removeKey?.checked);
          if (key.disabled) key.value = '';
          const sameUrl = fields.url.value.trim() === saved.url;
          key.placeholder = saved.hasKey && sameUrl ? '********' : 'Необязательно';
          $('aiHint').textContent = locked ? 'Снимите галочку, чтобы изменить общее подключение к ИИ.'
            : fields.removeKey?.checked ? 'После сохранения запросы будут отправляться без API-ключа.'
            : saved.hasKey && !sameUrl ? 'Для нового адреса введите его ключ, если провайдер требует авторизацию.'
            : saved.hasKey ? 'Чтобы заменить сохранённый ключ, введите новый. Пустое поле сохраняет прежний ключ.'
            : 'Введите полный адрес Chat Completions и имя модели. Ключ нужен, если провайдер требует авторизацию.';
        };
        fields.locked.onchange = sync;
        fields.url.oninput = sync;
        if (fields.removeKey) fields.removeKey.onchange = sync;
        $('dialog').addEventListener('close', () => { key.value = ''; }, { once: true });
        sync();
      },
    },
  );
}
async function wiki() {
  state.status = await api('status');
  const configured = state.status.aiConfigured;
  const p = state.project;
  const text = configured
    ? 'Провайдер ИИ получит описание модели, паспорта данных и правила. Строки реестров, журнал событий и история сценариев исключены. Проверьте содержимое описаний перед отправкой.'
    : 'Для генерации Wiki укажите адрес API и модель в настройках подключения.';
  function drawWiki() {
    const out = $('wikiText'),
      wiki = p.wiki;
    if (!out || typeof wiki?.text !== 'string') return;
    let list;
    for (const line of wiki.text.split(/\r?\n/)) {
      const heading = /^(#{1,6})\s+(.+)$/.exec(line);
      const bullet = /^\s*(?:[-*+]\s+|\d+\.\s+)(.+)$/.exec(line);
      if (bullet) {
        if (!list) {
          list = document.createElement('ul');
          out.append(list);
        }
        const item = document.createElement('li');
        item.textContent = bullet[1];
        list.append(item);
        continue;
      }
      list = null;
      if (!line.trim()) continue;
      const el = document.createElement(heading ? 'h' + Math.min(4, heading[1].length + 1) : 'p');
      el.textContent = heading ? heading[2] : line;
      out.append(el);
    }
  }
  const downloadButton = button('wiki-download', 'Скачать Markdown', 'export', 'small');
  forms.modal(
    'Wiki проекта',
    `<div class="notice">${text}</div>${p.wiki?.stale ? '<p id="oldWiki" class="issue-note">После генерации проект изменился. Проверьте актуальность Wiki.</p>' : ''}${button('wiki-settings', 'Настройки API', 'server', 'small')}${p.wiki?.text ? downloadButton : ''}<article id="wikiText" class="wiki-output"></article>`,
    configured
      ? async (f) => {
          const btn = f.querySelector('[type=submit]');
          btn.textContent = 'Генерация…';
          try {
            const version = state.version;
            const result = await api('wiki', { project: p });
            if (state.project !== p || state.version !== version)
              throw new Error('Открытый проект изменился. Повторите генерацию для текущей модели.');
            change(() => {
              p.wiki = { text: result.text, generatedAt: new Date().toISOString(), sourceRevision:state.revision };
            });
            if ($('dialog').open && $('wikiText')) {
              $('wikiText').replaceChildren();
              $('oldWiki')?.remove();
              drawWiki();
              $('dialogFoot').innerHTML = downloadButton + button('close-dialog', 'Закрыть', 'check');
            } else toast('Wiki сохранена в проекте');
          } finally {
            btn.textContent = 'Сформировать Wiki';
          }
          return false;
        }
      : null,
    {
      wide: true,
      kicker: p.name,
      save: p.wiki?.text ? 'Обновить Wiki' : 'Сформировать Wiki',
      onReady: drawWiki,
    },
  );
}
const examples = [
  { id: 'construction-finance', name: 'Финансовый контроль строительства', summary: 'Найдите повтор на 1,2 млн ₽ в акте А-11. Проследите исправленные строки до регистра работ, разноски платежей и заявки на 3 млн ₽ к 5 декабря.' },
  { id: 'concrete-acceptance', name: 'Приёмка бетонных работ', summary: 'У накладной ТН-08 пропущен номер партии. Проследите исправление П-408 через серию Б17-Б до лабораторной строки ЛА-102 и комплекта ИД-Б17.' },
  { id: 'arithmetic-lineage', name: 'Простая арифметика · Путь параметра a', summary: 'Начните с результата f = 26. Проследите, как a = 5 проходит через две ветви и влияет на оба слагаемых.' },
  { id: 'video-startup', name: 'IT-продукт · Скорость запуска видео', summary: 'Десять преобразований ведут от восьми строк журнала плеера до решения о выпуске. Проверьте, какие просмотры успели показать первый кадр за две секунды.' },
  { id: 'receivables-aging', name: 'Бухгалтерия · Дебиторская задолженность', summary: 'Десять преобразований ведут от актов и банковской выписки до оценки поступлений в 135 500 ₽. Проследите, какие оплаты и сроки повлияли на итог.' },
  { id: 'order', name: 'Обработка заказа', summary: 'Короткий пример. Заявка превращается в подтверждённый заказ и передаётся на склад.' },
];
async function loadExample(id) {
  if (id === 'order') return demo();
  const response = await fetch('/examples/' + id + '.json');
  if (!response.ok) throw new Error('Не удалось загрузить пример проекта.');
  return response.json();
}
function chooseExample() {
  forms.modal('Примеры проектов',
    `<div class="field"><label for="exampleChoice">Пример</label><select id="exampleChoice" name="example" aria-describedby="exampleSummary">${options(examples, examples[0].id)}</select></div>
     <p id="exampleSummary"></p><p class="notice">Открытие примера заменит текущий общий проект. Перед заменой можно скачать его JSON. В этой вкладке замену можно отменить через Ctrl+Z.</p>
     ${button('json', 'Скачать текущий проект', 'export', 'small')}`,
    async form => {
      const select = form.elements.example;
      const version = state.version, previous = state.project, id = select.value;
      const example = await loadExample(id);
      await api('validate', { project: example });
      if (!select.isConnected || !$('dialog').open || select.value !== id) return false;
      if (state.conflict || previous !== state.project || version !== state.version)
        throw new Error('Проект изменился. Проверьте состояние сохранения и откройте пример снова.');
      change(() => { state.project = example; });
      switchProcess(example.processes[0].id);
      diagram.fit();
    },
    { save: 'Заменить проект примером', onReady: form => {
      const select = form.elements.example;
      const describe = () => { $('exampleSummary').textContent = examples.find(x => x.id === select.value).summary; };
      select.onchange = describe;
      describe();
    } },
  );
}
function help() {
  forms.modal(
    'Управление схемой',
    `<div class="help-grid">
    <b>Блок</b><span>Перетащите для перемещения. Двойной щелчок открывает свойства и правила преобразования.</span>
    <b>Группа</b><span>Удерживая Shift, щёлкните по блокам или протяните рамку с пустого места. Перетащите любой выбранный блок. Shift + щелчок снимает выделение с блока.</span>
    <b>Раздел</b><span>Потяните за название или границу раздела, чтобы переместить все его блоки.</span>
    <b>Стрелка</b><span>Протяните линию от точки на границе блока или выберите два блока инструментом соединения.</span>
    <b>Крепление</b><span>Выберите стрелку и перетащите её конец на нужную сторону блока. Чтобы оставить конец свободным, отпустите его на поле.</span>
    <b>Видимость</b><span>Значок глаза в каталоге переключает три состояния — показать, приглушить и скрыть.</span>
    <b>Трассировка</b><span>Выберите блок, данные и направление. Подсветка показывает маршрут, в списке этапов видны преобразования.</span>
    <b>V / H / C</b><span>Выбор, перемещение поля и соединение.</span>
    <b>Колесо / F</b><span>Изменить масштаб или показать всю схему.</span>
    <b>Ctrl+Z / Ctrl+Y</b><span>Отменить или повторить изменение.</span></div>`,
    null,
    { wide: true, kicker: 'OpenProcess' },
  );
}
function saveInfo() {
  if (state.conflict) {
    forms.modal(
      'Проект изменён на сервере',
      '<p class="field-note">Скачайте свою версию в JSON перед загрузкой общей версии. Загрузка заменит изменения в этой вкладке.</p>',
      async () => {
        const r = await api('project');
        accept(r);
      },
      {
        save: 'Загрузить общую версию',
        foot:
          button('json', 'Скачать свою версию', 'export') +
          '<button class="btn primary" type="submit">Загрузить общую версию</button>',
      },
    );
  } else if (state.error) {
    forms.modal(
      'Ошибка сохранения',
      '<p>' + esc(state.error) + '</p>',
      async () => {
        await save();
        if (state.error) throw new Error(state.error);
      },
      { save: 'Повторить' },
    );
  } else
    forms.modal(
      'Хранение проекта',
      `<p>Проект сохраняется на компьютере, где запущен OpenProcess.exe.</p><div class="prop"><b>Адреса редактора</b>${(state.status.lanUrls?.length ? state.status.lanUrls : [location.origin]).map((url) => '<p><code>' + esc(url) + '</code></p>').join('')}</div>`,
      null,
      { kicker: state.project.name },
    );
}
const actions = {
  'close-dialog': () => $('dialog').close(),
  about: () =>
    forms.modal('OpenProcess', '<p>Редактор процессов и маршрутов данных для локальной сети.</p>'),
  help,
  examples: chooseExample,
  project: () => forms.project(),
  'add-process': () => forms.process(),
  'add-data': () => forms.dataset(),
  'add-node': () => forms.node(),
  'bpmn-palette': (b) => openPalette(b),
  'bpmn-append': (b) => openPalette(b, 'append'),
  'bpmn-replace': (b) => openPalette(b, 'replace'),
  'bpmn-connect': () => {
    const node = selected();
    if (state.selection?.kind !== 'node' || !node) return;
    state.mode = 'connect';
    state.placement = null;
    renderTools();
    renderDiagram();
    diagram.beginConnection(node.id);
    $('canvasHint').textContent = 'Выберите блок-получатель';
  },
  'close-palette': closeMenu,
  'add-section': () => forms.section(),
  'add-note': () => forms.note(),
  links: () => forms.links(),
  'toggle-nav': () => {
    document.body.classList.toggle(innerWidth <= 820 ? 'mobile-open' : 'sidebar-collapsed');
  },
  'add-more': (b) =>
    menu(b, [
      ['add-node', 'Блок', 'block'],
      ['add-note', 'Надпись', 'note'],
      ['add-section', 'Раздел', 'section'],
    ]),
  'process-menu': (b) =>
    menu(b, [
      ['edit-process', 'Свойства процесса', 'edit'],
      ['sections', 'Разделы', 'section'],
      ['links', 'Связи процессов', 'link'],
    ]),
  'edit-process': () => forms.process(proc().id),
  sections: () => {
    forms.modal(
      'Разделы процесса',
      proc()
        .sections.map(
          (s) =>
            `<div class="list-item"><div>${chip(s)}</div><button type="button" class="iconbtn" data-section="${esc(s.id)}" aria-label="Изменить">${icon('edit')}</button></div>`,
        )
        .join('') || '<p class="muted">В этом процессе пока нет разделов.</p>',
      null,
      { foot: button('add-section', 'Добавить раздел', 'plus', 'primary') },
    );
  },
  undo: () => historyMove(true),
  redo: () => historyMove(false),
  fit: () => diagram.fit(),
  'zoom-out': () => diagram.zoomBy(1 / 1.2),
  'zoom-in': () => diagram.zoomBy(1.2),
  'edit-selection': () => {
    if (selected()) forms.edit(state.selection.kind, state.selection.id);
  },
  'delete-selection': () => {
    const i = selected();
    if (i) forms.confirmRemove(state.selection.kind, i.id, i.name || i.text || 'Стрелка');
  },
  'close-panel': () => (state.traceView ? closeTrace() : select(null, null)),
  diagram: closeTrace,
  diagnostics: () => checkProject(),
  'project-scenario': () => scenario(),
  events: () => showEvents({project:state.project,forms,visit,change,toast}),
  scenario: () => scenario(state.traceStart,state.traceData),
  'reveal-route': () => {
    state.trace.reveal = !state.trace.reveal;
    renderPanel();
    renderDiagram();
    diagram.fit();
  },
  trace: async () => {
    const n = state.selection?.kind === 'node' ? selected() : null;
    if (n) state.traceStart = n.id;
    state.traceSide = null;
    state.traceView = true;
    render();
    await trace();
  },
  'run-trace': trace,
  'trace-report': () => {
    if (!state.trace) return;
    const { steps, connections } = state.trace;
    const used = new Set(steps.flatMap(s => [...s.inputs, ...s.outputs]));
    const report = {
      projectName: state.project.name, dataName: getData(state.traceData).name, startId: state.traceStart,
      direction: traceDirections.find(d => d.id === state.direction).name, steps, connections,
      datasets: state.project.datasets.filter(d => used.has(d.id)),
      dataId:state.traceData, revision:state.revision, version:state.version,
      readings:state.trace.readings, unsaved:state.saved!==state.version,
      project:state.project, processes:state.project.processes, links:state.project.links, issues:state.issues,
    };
    const popup = window.open('/trace.html', '_blank', 'popup,width=1180,height=850,resizable=yes,scrollbars=yes');
    if (!popup) return toast('Разрешите всплывающие окна для OpenProcess и снова откройте маршрут.');
    reportWindows.set(popup, structuredClone(report));
  },
  layout: async () => {
    const p = proc(),
      version = state.version;
    const result = await api('layout', { project: state.project, processId: p.id });
    if (state.version !== version || proc() !== p)
      throw new Error('Схема изменилась. Повторите выравнивание.');
    const positions = new Map(result.process.nodes.map((n) => [n.id, n]));
    change(() => {
      for (const node of p.nodes) {
        const position = positions.get(node.id);
        node.x = position.x;
        node.y = position.y;
      }
    });
    diagram.fit();
  },
  export: (b) =>
    menu(b, [
      ['json', 'Скачать JSON', 'code'],
      ['excel', 'Скачать Excel', 'table'],
      ['print', 'Печать / PDF', 'print'],
      null,
      ['import', 'Импорт JSON', 'upload'],
    ]),
  json: () =>
    download(JSON.stringify(state.project, null, 2), state.project.name + '.json', 'application/json'),
  excel: async () => {
    const p = state.project;
    download(await api('excel', { project: p }, undefined, true), p.name + '.xlsx');
  },
  print: () => diagram.print(),
  import: () => $('file').click(),
  'import-bpmn': () => $('bpmnFile').click(),
  wiki,
  'wiki-settings': wikiSettings,
  'network-settings': async () => networkSettings(await api('network-settings')),
  'wiki-download': () => {
    if (state.project.wiki?.text)
      download(
        state.project.wiki.text,
        state.project.name + ' — Wiki.md',
        'text/markdown;charset=utf-8',
      );
  },
  'save-status': saveInfo,
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!$('menu').contains(e.target) && menuAnchor !== b) closeMenu();
  if (!b || b.disabled) return;
  try {
    if (b.dataset.bpmnType) return chooseType(b.dataset.bpmnType);
    if (b.dataset.process) return switchProcess(b.dataset.process, state.traceView);
    if (b.dataset.inspect) return inspectData(b.dataset.inspect, b.dataset.node, b.dataset.side);
    if (b.dataset.jump || b.dataset.traceJump) {
      switchProcess(b.dataset.jump || b.dataset.traceJump, !!b.dataset.traceJump);
      select('node', b.dataset.node);
      diagram.centerOn(b.dataset.node);
      return;
    }
    if (b.dataset.data) return forms.dataset(b.dataset.data);
    if (b.dataset.section) return forms.section(b.dataset.section);
    if (b.dataset.visible) {
      const id = b.dataset.visible;
      state.visibility[id] = { show: 'dim', dim: 'hide', hide: 'show' }[state.visibility[id] || 'show'];
      renderSidebar();
      if (state.trace) { state.trace.reveal = false; renderPanel(); }
      renderDiagram();
      return;
    }
    const a = b.dataset.action;
    if (!a) return;
    if ($('menu').contains(b)) closeMenu();
    if (a.startsWith('mode-')) {
      state.mode = a.slice(5);
      renderTools();
      renderDiagram();
      return;
    }
    await actions[a]?.(b);
  } catch (err) {
    toast(err.message);
  }
});
document.addEventListener('change', (e) => {
  const name = { traceStart: 'traceStart', traceData: 'traceData', traceDirection: 'direction', traceSide:'traceSide' }[
    e.target.id
  ];
  if (name) {
    if (name === 'traceStart' || name === 'traceData') state.traceSide = null;
    state[name] = e.target.value;
    state.trace = null;
    state.traceToken++;
    renderPanel();
    renderDiagram();
  }
});
setupBpmnImport($('bpmnFile'), {
  modal: forms.modal,
  project: () => state.project,
  stamp: () => state.version,
  apply: (merged, id) => {
    change(() => {
      state.project = merged;
    });
    switchProcess(id);
    toast('Процессы добавлены');
  },
});
$('file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 16 * 1024 * 1024) throw new Error('Размер файла превышает 16 МиБ.');
    const imported = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (
      new Blob([JSON.stringify({ project: imported, revision: state.revision })]).size >
      4 * 1024 * 1024
    )
      throw new Error('Размер модели превышает 4 МиБ.');
    await api('validate', { project: imported });
    forms.modal(
      'Импортировать проект?',
      `<p>Проект «${esc(imported.name)}» заменит открытую модель. В файле процессов — ${imported.processes.length}, наборов данных — ${imported.datasets.length}.</p>`,
      () => {
        change(() => {
          state.project = imported;
        });
        switchProcess(imported.processes[0].id);
      },
      { save: 'Импортировать' },
    );
  } catch (err) {
    forms.modal('Ошибка импорта', '<p>' + esc(err.message) + '</p>');
  }
};
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    diagram.cancel();
    closeMenu();
    if (!$('dialog').open) {
      state.mode = 'select';
      document.body.classList.remove('mobile-open');
      renderTools();
      renderDiagram();
    }
    return;
  }
  if (
    !state.project ||
    $('dialog').open ||
    e.target.closest('input,textarea,select,[contenteditable=true]')
  )
    return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (['z', 'y', 's'].includes(key)) {
      e.preventDefault();
      if (key === 's') save();
      else historyMove(key === 'z' && !e.shiftKey);
    }
    return;
  }
  if (key === 'delete') actions['delete-selection']();
  if (key === 'f') diagram.fit();
  if (['v', 'h', 'c'].includes(key)) {
    state.mode = { v: 'select', h: 'pan', c: 'connect' }[key];
    renderTools();
    renderDiagram();
  }
});
window.addEventListener('beforeunload', (e) => {
  if (state.version !== state.saved) {
    e.preventDefault();
    e.returnValue = '';
  }
});
async function init() {
  try {
    const [r, status] = await Promise.all([api('project'), api('status')]);
    state.status = status;
    if (r.project) accept(r);
    else {
      state.project = await loadExample('construction-finance');
      state.processId = proc().id;
      state.revision = r.revision;
      state.version++;
      refreshIssues();
      render();
      await save();
      if (state.conflict && state.version === 1) {
        const first = await api('project');
        if (state.version === 1 && first.project) accept(first);
      }
    }
  } catch (e) {
    forms.modal(
      'Не удалось открыть проект',
      '<p>' + esc(e.message) + '</p>',
      () => {
        location.reload();
      },
      { save: 'Повторить' },
    );
  }
}
init();
// Never replace an editable snapshot while the user has a form or a pointer gesture open.
setInterval(async () => {
  if (
    !state.project ||
    document.hidden ||
    !document.hasFocus() ||
    document.querySelector('dialog[open]') ||
    diagram.drag ||
    state.busy ||
    state.conflict ||
    state.version !== state.saved
  )
    return;
  const version = state.version,
    revision = state.revision;
  try {
    const remote = await api('project');
    if (
      remote.revision !== revision &&
      remote.project &&
      version === state.version &&
      revision === state.revision &&
      !document.querySelector('dialog[open]') &&
      !diagram.drag
    )
      accept(remote);
  } catch {
    /* Next refresh or explicit save can recover a transient LAN outage. */
  }
}, 12000);
