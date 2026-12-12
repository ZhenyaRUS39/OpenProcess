import { esc, chip, plural, icon, tool, api } from './ui.js';
import { groupProcesses, overview, connectProcesses, routeMap } from './trace-map.js';
import { describe, fmt } from './scenario.js';

const get = id => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const motion = () => reduced.matches ? 'instant' : 'smooth';
const stepCount = n => plural(n, ['шаг', 'шага', 'шагов']);
const processCount = n => plural(n, ['процесс', 'процесса', 'процессов']);
const issueCount = n => plural(n, ['замечание', 'замечания', 'замечаний']);


function prepare(report) {
  const project = report.project;
  const processes = project?.processes || report.processes || [];
  const results = new Map((report.readings || []).map(v => [v.dataId, v]));
  const data = new Map((project?.datasets || report.datasets).map(d => [d.id, {...d, result:results.get(d.id)}]));
  const names = (ids,step) => ids.map(id => {
    const d = data.get(id), value = d?.result;
    if (step && value?.nodeId === step.nodeId && Number.isFinite(value.value)) {
      const shown = fmt(value.value) + (d.unit ? ' '+d.unit : '');
      return d.name.length <= 10 ? d.name+' = '+shown : shown+' · '+d.name;
    }
    return d?.name || id;
  }).join(', ');
  const nodes = new Map(processes.flatMap(p => p.nodes.map(n => [n.id, n])));
  const steps = report.steps.map(s => ({
    ...s, node: nodes.get(s.nodeId), incoming: [], outgoing: [], issues: [], alerts: [],
  }));
  const byId = new Map(steps.map(s => [s.nodeId, s]));
  const seed = byId.get(report.startId);
  const columns = [];
  for (const s of steps) (columns[s.column] ??= []).push(s);
  // Parallel arrows may have different conditions. The server returns them
  // in project order, with only the data involved in this traversal.
  const arrows = new Map();
  for (const edge of [...processes.flatMap(p => p.edges), ...(project?.links || report.links || [])]) {
    const from = edge.fromNode || edge.from;
    if (!arrows.has(from)) arrows.set(from, []);
    arrows.get(from).push(edge);
  }
  const edges = report.connections.map(connection => {
    const source = byId.get(connection.from), target = byId.get(connection.to);
    const candidates = arrows.get(connection.from) || [];
    const i = candidates.findIndex(e => (e.toNode || e.to) === connection.to &&
      connection.data.every(id => e.data.includes(id)));
    const origin = i >= 0 ? candidates.splice(i, 1)[0] : null;
    const implicit = target.node && target.outputs.length && !Array.isArray(target.node.rules);
    const edge = { ...connection, source, target, implicit, id: origin?.id, condition: origin?.condition, name: origin?.name };
    source.outgoing.push(edge);
    target.incoming.push(edge);
    return edge;
  });
  const used = new Set(edges.map(e => e.id));
  for (const issue of report.issues || []) {
    const s = byId.get(issue.nodeId);
    if (!s || issue.kind === 'condition') continue; // Conditions accompany the corresponding ports.
    if (issue.edgeId && !used.has(issue.edgeId)) continue;
    if (issue.dataId && !s.inputs.includes(issue.dataId) && !s.outputs.includes(issue.dataId)) continue;
    const affected = (issue.affected || []).filter(a => byId.get(a.nodeId)?.outputs.includes(a.dataId));
    const message = [data.get(issue.dataId)?.name, issue.message, issue.confirmed && issue.reason,
      affected.length && 'Затронутые результаты · ' + names([...new Set(affected.map(a => a.dataId))])].filter(Boolean).join(' · ');
    const entry = { ...issue, message };
    s.issues.push(entry);
    if (!issue.confirmed && issue.level !== 'info') s.alerts.push(entry);
  }
  return { steps, seed, columns, edges, groups: groupProcesses(steps, edges), data, names };
}

function endpoints(label, steps, field, names) {
  const input = field === 'inputs';
  const items = steps.flatMap(s => {
    const adjacent = input ? s.incoming : s.outgoing;
    const ids = s[field].filter(id => !adjacent.some(e => e.data.includes(id)));
    if (!ids.length && (s[field].length || adjacent.length)) return [];
    const title = names(ids.length ? ids : input ? s.outputs : s.inputs,s);
    return [`<a href="#step-${s.number}"><strong>${esc(title)}</strong>
      <span>${s.number} · ${esc(s.name)} · ${esc(s.processName)}</span></a>`];
  });
  return `<details class="endpoints"><summary>${label} · ${items.length} ${icon('down', 14)}</summary>
    <div>${items.join('') || '<p>Замкнутый маршрут</p>'}</div></details>`;
}

function passport(d) {
  const fields = [
    ['Источник', d.source], ['Лист', d.sheet], ['Столбец', d.column], ['Ответственный', d.owner],
    ['Версия', d.sourceVersion], ['Тип', d.valueType],
    ['Период', d.period], ['Единица', d.unit], ['Детализация', d.grain], ['Ключ записи', d.keyField],
  ].filter(([, v]) => v);
  if (!fields.length) return '';
  return `<details class="passport"><summary>Паспорт данных</summary>
    <dl>${fields.map(([label, v]) => `<dt>${label}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>`;
}

function ports(s, field, data, selected) {
  if (!s[field].length) return '';
  const input = field === 'inputs';
  return `<div class="report-ports"><h3>${input ? 'Входные данные' : 'Выходные данные'}</h3><ul>${s[field].map(id => {
    const adjacent = (input ? s.incoming : s.outgoing).filter(e => e.data.includes(id));
    const links = adjacent.map(edge => {
      const other = input ? edge.source : edge.target;
      const condition = edge.condition ? `<span class="condition">${esc(edge.name || 'Условие')} · ${esc(edge.condition)}</span>` : '';
      return `<span><a href="#step-${other.number}">${input ? 'из шага' : 'к шагу'} ${other.number} · ${esc(other.name)}</a>${condition}</span>`;
    });
    const supplier = input && s.node?.externalInputs?.find(item => item.dataId === id);
    if (supplier) links.push(`<span>Внешний ввод · ${esc(supplier.supplier)}</span>`);
    const d = data.get(id);
    return `<li${selected === id ? ' class="selected-port"' : ''}>${chip(d)}
      <span class="port-links">${links.join('')}</span>${passport(d)}</li>`;
  }).join('')}</ul></div>`;
}

function dependency(s, id, names) {
  if (s.node.constants?.includes(id)) return 'Константа · значение не зависит от входов';
  if (!s.node.inputs.length) return 'Источник в модели · входов нет';
  if (!Array.isArray(s.node.rules)) {
    return s.node.inputs.length === 1 ? 'По умолчанию · используется единственный вход'
      : 'По умолчанию · выход зависит от всех входов блока';
  }
  const rules = s.node.rules.filter(rule => rule.output === id).map(rule => names([rule.input]) +
      (rule.role === 'key' ? ' (ключ)' : rule.role === 'filter' ? ' (отбор)' : ''));
  return rules.length ? 'Явная зависимость · ' + rules.join(', ') : 'Для выхода не указаны входы';
}

function stepCard(s, data, names, selected) {
  const readings = [...new Set([...s.inputs, ...s.outputs])].map(id => {
    const d = data.get(id);
    if (d.result?.nodeId !== s.nodeId) return '';
    const expr = describe(d.calc, id => Number.isFinite(data.get(id)?.result?.value)
      ? fmt(data.get(id).result.value) : names([id]));
    const result = d.result.error || (expr + (d.calc?.op === 'source' ? '' : ' = ' + fmt(d.result.value)) +
      (d.unit ? ' ' + d.unit : ''));
    return `<div class="live-reading${d.result.error?' stop':''}"><b>${esc(d.name)}</b><span>${esc(result)}</span></div>`;
  }).join('');
  const dependencies = s.node ? s.outputs.map(id => `<div><b>${esc(names([id]))}</b> · ${esc(dependency(s, id, names))}</div>`).join('') : '';
  const issues = s.issues.map(issue => `<div class="step-issue${s.alerts.includes(issue) ? ' warning' : ''}">
    <strong>${issue.confirmed ? 'Подтверждено' : issue.level === 'info' ? 'Справка' : 'Проверить'}</strong> · ${esc(issue.message)}</div>`).join('');
  return `<article id="step-${s.number}" tabindex="-1" aria-labelledby="title-${s.number}">
    <header class="step-header"><span class="report-index">${s.number}</span><div><p>${esc(s.processName)}</p>
      <h2 id="title-${s.number}">${esc(s.name)}</h2></div></header>
    ${issues}${ports(s, 'inputs', data, selected)}
    ${readings ? '<h3>Расчёт по правилам этой версии</h3>'+readings : ''}
    <div class="report-rule"><h3>Преобразование · описание автора</h3><p>${esc(s.transformation?.trim() || 'Описание преобразования не задано.')}</p></div>
    ${ports(s, 'outputs', data, selected)}
    ${dependencies ? `<div class="dependency">${dependencies}</div>` : ''}
    <footer><button class="btn small" data-jump="${s.number}">${icon('external', 15)}Показать на схеме</button>
      <button class="btn flat small" data-locate="${s.number}">${icon('route', 15)}На карте пути</button></footer>
  </article>`;
}

function stepLinks(steps) {
  return steps.map(s => `<a href="#step-${s.number}"><span>${s.number}</span>${esc(s.name)}${s.alerts.length ? '<em>!</em>' : ''}</a>`).join('');
}

function playerMarkup() {
  return `<div class="map-toolbar">
    <div class="playback" role="group" aria-label="Прохождение маршрута">
      <button class="btn primary" id="play">Пройти по шагам</button>
      ${tool('prev', 'Назад', 'right')}${tool('next', 'Вперёд', 'right')}
      <span id="stage"></span>
    </div>
    <div class="scale" role="group" aria-label="Масштаб карты">
      ${tool('zoom-out', 'Уменьшить', 'minus')}<button id="scale" title="Масштаб 100%">100%</button>
      ${tool('zoom-in', 'Увеличить', 'plus')}${tool('fit', 'Вместить путь', 'fit')}
    </div>
  </div>`;
}

function render(report, picker) {
  const { steps, seed, columns, edges, groups, data, names } = prepare(report);
  const root = get('report');
  const alerts = steps.flatMap(s => s.alerts);
  const selected = report.dataId;
  document.title = report.dataName + ' · Маршрут данных';
  get('report-pins').innerHTML = `<a class="pin-home" href="#processes">${icon('flow')}<strong>OpenProcess</strong></a>
    ${endpoints('Источники', steps, 'inputs', names)}
    <a id="report-subject" href="#step-${seed.number}" title="${esc(report.dataName)}">${icon('db', 15)}<b>${esc(report.dataName)}</b></a>
    ${endpoints('Получатели', steps, 'outputs', names)}`;
  root.innerHTML = `<div class="report-title"><div>
    <p>${esc(report.projectName)}${report.revision != null ? ' · Версия ' + esc(report.revision) : ''}${report.unsaved?' · с локальными изменениями':''}</p>
    <h1>${esc(report.dataName)}</h1>
    <div class="report-meta"><span>${esc(report.direction)}</span><i></i>
      <a href="#step-${seed.number}">${esc(seed.name)}</a><i></i><span>${stepCount(steps.length)}</span><i></i>
      <span>${processCount(groups.length)}</span>
      ${alerts.length ? `<a class="problem-link" href="#step-${steps.find(s => s.alerts.length).number}">${issueCount(alerts.length)}</a>` : ''}
    </div>
    </div>${picker}</div>
    <p id="trace-notice" role="status"></p>
    <section id="processes" class="route-map">
      <div class="map-heading"><h2>Карта маршрута</h2>
        <span>Модель · возможные пути без истории выполнения</span>
      </div>
      ${overview(groups, seed, names)}
      <div id="path">${playerMarkup()}
        ${routeMap(columns, edges, seed, names)}
        <div class="legend"><span>Явная передача</span><span>Зависимость по умолчанию</span>
          <button data-locate="${seed.number}">К выбранному блоку ${icon('right', 14)}</button>
        </div>
        <div id="focus" aria-live="polite" hidden></div>
      </div>
    </section>
    <div class="report-body"><nav aria-label="Шаги маршрута"><h2>Шаги маршрута</h2>
      ${groups.map(group => `<h3 class="nav-process">${esc(group.name)}</h3>${stepLinks(group.steps)}`).join('')}
    </nav>
    <section aria-label="Преобразования по шагам">${steps.map(s => stepCard(s, data, names, selected)).join('')}</section></div>`;
  const disconnect = connectProcesses(root, groups, names);
  const controller = new AbortController();
  const { signal } = controller;
  const player = bindMap({ root, steps, columns, groups, names, seed, signal });
  const links = new Map([...root.querySelectorAll('nav a')].map(a => [a.hash, a]));
  const articles = [...root.querySelectorAll('article')];
  let current;
  const highlight = () => {
    let lo = 0, hi = articles.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (articles[mid].getBoundingClientRect().top <= 98) lo = mid;
      else hi = mid;
    }
    if (scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight) lo = articles.length - 1;
    const next = links.get('#' + articles[lo].id);
    if (current === next) return;
    current?.removeAttribute('aria-current');
    next.setAttribute('aria-current', 'step');
    current = next;
  };
  window.addEventListener('scroll', highlight, { passive: true, signal });
  document.addEventListener('click', event => {
    for (const pin of document.querySelectorAll('.endpoints[open]')) {
      if (!pin.querySelector('summary').contains(event.target)) pin.open = false;
    }
    if (event.target.closest('a, .endpoints')) player.pause();
    const button = event.target.closest('[data-jump]');
    if (!button) return;
    const s = steps[Number(button.dataset.jump) - 1];
    if (!window.opener || window.opener.closed) {
      button.textContent = 'Окно редактора закрыто';
      button.disabled = true;
      return;
    }
    window.opener.postMessage({type: 'openprocess:jump', nodeId: s.nodeId, processId: s.processId}, location.origin);
    window.opener.focus();
  }, { signal });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      for (const pin of document.querySelectorAll('.endpoints[open]')) {
        pin.open = false;
        pin.querySelector('summary').focus();
      }
    }
  }, { signal });
  if (/^#step-\d+$/.test(location.hash)) document.querySelector(location.hash)?.scrollIntoView();
  highlight();
  return {
    dispose() { controller.abort(); disconnect(); player.pause(); },
    ...player,
  };
}

function bindMap({ root, steps, columns, groups, names, seed, signal }) {
  const viewport = root.querySelector('.map-scroll'), plane = viewport.querySelector('.map-plane');
  const blocks = [...plane.querySelectorAll('.map-node')];
  const wires = [...plane.querySelectorAll('.map-edge')];
  const controls = [...root.querySelectorAll('.process-node')];
  const action = key => root.querySelector(`[data-action="${key}"]`);
  const play = get('play'), focus = get('focus'), scale = get('scale');
  const last = columns.length - 1;
  let zoom = 1, timer = 0, cursor = -1;
  const update = () => {
    play.dataset.playing = Boolean(timer);
    play.textContent = timer ? 'Пауза' : cursor < 0 ? 'Пройти по шагам' : cursor === last ? 'Сначала' : 'Продолжить';
    get('stage').textContent = cursor < 0 ? '' : `Этап ${cursor + 1} из ${last + 1}`;
    action('prev').disabled = cursor < 1;
    action('next').disabled = cursor === last;
  };
  function pause() {
    clearTimeout(timer);
    timer = 0;
    update();
  }
  function center(items, behavior = motion()) {
    const first = blocks[items[0].number - 1].getBoundingClientRect();
    const end = blocks[items.at(-1).number - 1].getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    const left = end.right - first.left > view.width ? first.left - view.left - 16
      : (first.left + end.right - view.left - view.right) / 2;
    const top = end.bottom - first.top > view.height ? first.top - view.top - 12
      : (first.top + end.bottom - view.top - view.bottom) / 2;
    viewport.scrollBy({ left, top, behavior });
  }
  function setZoom(next) {
    const bounds = plane.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    const x = (view.left + view.width / 2 - bounds.left) / zoom;
    const y = (view.top + view.height / 2 - bounds.top) / zoom;
    zoom = Math.max(0.1, Math.min(2, next));
    plane.style.zoom = zoom;
    viewport.scrollTo({ left: x * zoom - view.width / 2, top: y * zoom - view.height / 2 });
    scale.textContent = Math.round(zoom * 100) + '%';
    action('zoom-in').disabled = zoom >= 2;
    action('zoom-out').disabled = zoom <= 0.1;
  }
  function show(items, stage, group = null) {
    const active = new Set(items.map(s => s.number));
    for (const block of blocks) {
      block.classList.toggle('active', active.has(Number(block.dataset.number)));
      block.classList.toggle('visited', Number(block.dataset.column) < stage);
    }
    for (const wire of wires) wire.classList.toggle('passing', active.has(Number(wire.dataset.to)));
    controls.forEach((control, i) => {
      const selected = groups[i] === group;
      control.setAttribute('aria-pressed', selected);
      control.classList.toggle('playing', !group && items.some(s => s.processId === groups[i].id));
    });
    const flagged = items.filter(s => s.alerts.length);
    focus.hidden = false;
    const info = group ? stepLinks(items) : items.map(s =>
      `<a href="#step-${s.number}"><span>${s.number}</span><b>${esc(s.name)}</b> ${esc(names(s.outputs.length ? s.outputs : s.inputs,s))}</a>`).join('');
    focus.innerHTML = `<strong>${group ? esc(group.name) : items.length > 1 ? 'На одном этапе' : 'Шаг'}</strong>
      <div class="focus-links">${info}</div>
      ${flagged.map(s => `<a class="focus-alert" href="#step-${s.number}">Проверить шаг ${s.number} · ${esc(s.alerts[0].message)}</a>`).join('')}`;
    center(items);
    return flagged.length > 0;
  }
  function advance(index, auto) {
    pause();
    cursor = index;
    const stop = show(columns[cursor], cursor);
    if (auto && cursor < last && !stop) timer = setTimeout(() => advance(cursor + 1, true), 1850);
    update();
  }
  function revealMap() {
    const area = get('path'), rect = area.getBoundingClientRect();
    if (rect.top < 60 || rect.bottom > innerHeight) area.scrollIntoView({behavior: motion(), block: 'start'});
  }
  root.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target === play) {
      if (timer) return pause();
      advance(cursor === last ? 0 : cursor + 1, true);
      revealMap();
    } else if (target.hasAttribute('data-group')) {
      cursor = -1;
      pause();
      const group = groups[Number(target.dataset.group)];
      show(group.steps, cursor, group);
      revealMap();
    } else if (target.hasAttribute('data-locate')) {
      cursor = -1;
      pause();
      show([steps[Number(target.dataset.locate) - 1]], cursor);
      revealMap();
    } else if (target === scale) setZoom(1);
    else switch (target.dataset.action) {
      case 'prev': advance(cursor - 1, false); break;
      case 'next': advance(cursor + 1, false); break;
      case 'zoom-out': setZoom(zoom / 1.2); break;
      case 'zoom-in': setZoom(zoom * 1.2); break;
      case 'fit': setZoom(Math.min(1, viewport.clientWidth / plane.offsetWidth, viewport.clientHeight / plane.offsetHeight)); break;
    }
  }, { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); }, { signal });
  update();
  center([seed], 'instant');
  return {
    pause,
    save() { return { zoom, x: viewport.scrollLeft, y: viewport.scrollTop }; },
    restore(view) { setZoom(view.zoom); viewport.scrollTo(view.x, view.y); },
  };
}

function mount(report) {
  // Only the frozen project is sent for another traversal. Returning to the
  // original result restores its map without fetching a live project.
  const project = report.project;
  const choices = [];
  if (project) {
    const datasets = new Map(project.datasets.map(d => [d.id, d]));
    for (const s of report.steps) {
      for (const id of s.outputs) {
        choices.push({ s, id, name: datasets.get(id).name });
      }
    }
  }
  function picker(index) {
    if (!choices.length) return '';
    return `<div class="result-picker">
      <label for="result">Откуда получен результат</label>
      <select id="result">
        <option value="-1">Исходный путь · ${esc(report.dataName)}</option>
        ${choices.map(({id, s, name}, i) => `<option value="${i}" data-id="${esc(id)}" ${i === index ? 'selected' : ''}>${esc(name)} · ${esc(s.name)} · ${esc(s.processName)}</option>`).join('')}
      </select>
      ${index < 0 ? '' : '<button id="original">Вернуться к исходному пути</button>'}
    </div>`;
  }
  const branchKey = storageKey + '-branch';
  let savedBranch;
  try { savedBranch = JSON.parse(sessionStorage.getItem(branchKey)); } catch {}
  let index = savedBranch?.index ?? -1, originalView = savedBranch?.originalView;
  let view = render({ ...report, ...savedBranch?.route }, picker(index));
  async function change(next) {
    if (next === index) return;
    view.pause();
    const select = get('result');
    select.disabled = true;
    get('trace-notice').textContent = '';
    let route = {};
    if (next >= 0) {
      const {s, id, name} = choices[next];
      try {
        const trace = await api('trace', { project, processId: s.processId, nodeId: s.nodeId,
          dataId: id, side: 'outputs', direction: 'upstream' });
        const blocks = new Map(project.processes.flatMap(p => p.nodes.map(n => [n.id, {name: n.name, processName: p.name}])));
        const steps = trace.steps.map((step, i) => ({ ...step, ...blocks.get(step.nodeId), number: i + 1 }));
        route = { dataId: id, dataName: name, startId: s.nodeId, direction: 'До выбранных данных',
          steps, connections: trace.connections };
      } catch (err) {
        get('trace-notice').textContent = 'Не удалось открыть путь. ' + err.message;
        select.disabled = false;
        select.value = index;
        return;
      }
    }
    if (index < 0) originalView = view.save();
    view.dispose();
    index = next;
    try {
      sessionStorage.removeItem(branchKey);
      if (index >= 0) sessionStorage.setItem(branchKey, JSON.stringify({ index, route, originalView }));
    } catch { /* The initial snapshot remains available. */ }
    history.replaceState(null, '', location.pathname + location.search);
    view = render({ ...report, ...route }, picker(index));
    if (next < 0) view.restore(originalView);
    window.scrollTo(0, 0);
    get('result').focus({preventScroll: true});
  }
  get('report').addEventListener('change', e => {
    if (e.target.id === 'result') change(Number(e.target.value));
  });
  get('report').addEventListener('click', e => {
    if (e.target.id === 'original' && !get('result').disabled) change(-1);
  });
}

// The snapshot belongs to this report window. Refreshing or following a branch
// must not re-read a shared project that another editor may have changed.
const storageKey = 'openprocess-trace-report';
let saved;
try { saved = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
if (saved) mount(saved);
else if (window.opener) {
  window.addEventListener('message', function receive(event) {
    if (event.source !== window.opener || event.origin !== location.origin || event.data?.type !== 'openprocess:trace') return;
    window.removeEventListener('message', receive);
    const report = event.data.report;
    try {
      sessionStorage.removeItem(storageKey + '-branch');
      const snapshot = report.project
        ? { ...report, processes: undefined, datasets: undefined, links: undefined }
        : report;
      sessionStorage.setItem(storageKey, JSON.stringify(snapshot));
    } catch { /* Still readable in memory. */ }
    mount(report);
  });
  window.opener.postMessage('openprocess:request-trace', location.origin);
}
