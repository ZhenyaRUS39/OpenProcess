import { esc, chip, plural } from './ui.js';

function routeMap(steps, connections, data, startId) {
  const columns = [];
  for (const step of steps) (columns[step.column] ??= []).push(step);
  const nodeWidth = 150, nodeHeight = 46, dx = 186, dy = 76;
  const height = columns.reduce((max, col) => Math.max(max, col.length), 1) * dy + 26;
  const width = columns.length * dx + 16;
  const positions = new Map();
  const blocks = columns.map((column, c) => column.map((s, row) => {
    const x = 18 + c * dx, y = (height - nodeHeight - (column.length - 1) * dy) / 2 + row * dy;
    positions.set(s.nodeId, {x, y: y + nodeHeight / 2});
    const value = (s.outputs.length ? s.outputs : s.inputs).map(id => data.get(id).name).join(', ');
    return `<a class="map-node${s.nodeId === startId ? ' map-seed' : ''}" style="left:${x}px;top:${y}px;width:${nodeWidth}px;height:${nodeHeight}px"
      href="#step-${s.number}" title="${esc(s.name + ' · ' + value)}"><b>${s.number}</b><span><strong>${esc(s.name)}</strong><small>${esc(value)}</small></span></a>`;
  }).join('')).join('');
  const paths = connections.map(edge => {
    const a = positions.get(edge.from), b = positions.get(edge.to);
    const x = a.x + nodeWidth, y = a.y;
    let path;
    if (a.x === b.x) {
      // A cycle shares one column. Keep its return arrow outside the nodes.
      const endY = b.y + 9;
      path = `M${x},${y-8} C${x+24},${y-25} ${x+24},${endY+15} ${x+2},${endY}`;
    } else if (b.x - a.x > dx) {
      const side = y > height / 2 ? 1 : -1;
      const lane = side === 1 ? Math.max(y, b.y) + nodeHeight / 2 + 9 : Math.min(y, b.y) - nodeHeight / 2 - 9;
      const end = b.y + side * 9;
      path = `M${x},${y} Q${x+14},${y} ${x+16},${lane} H${b.x-18} Q${b.x-14},${end} ${b.x-2},${end}`;
    } else {
      const mid = (x + b.x) / 2;
      path = `M${x},${y} C${mid},${y} ${mid},${b.y} ${b.x-2},${b.y}`;
    }
    return `<path d="${path}" marker-end="url(#map-arrow)"/>`;
  }).join('');
  return `<details class="route-map" open><summary>Карта маршрута</summary>
    <div class="map-scroll" tabindex="0" role="region" aria-label="Карта связей между шагами"><div class="map-plane" style="width:${width}px;height:${height}px">
    <svg width="${width}" height="${height}" aria-hidden="true"><defs><marker id="map-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="#6f76b5"/></marker></defs>
    <g fill="none" stroke="#8187be" stroke-width="1.8">${paths}</g></svg>${blocks}</div></div></details>`;
}

function render(report) {
  const { steps, datasets, connections } = report;
  const data = new Map(datasets.map(d => [d.id, d]));
  const byId = new Map(steps.map(s => [s.nodeId, s]));
  const source = byId.get(report.startId);
  const incoming = new Map(), outgoing = new Map();
  function connect(index, node, value, other) {
    if (!index.has(node)) index.set(node, new Map());
    const values = index.get(node);
    if (!values.has(value)) values.set(value, new Set());
    values.get(value).add(other);
  }
  for (const edge of connections) {
    for (const value of edge.data) {
      connect(incoming, edge.to, value, edge.from);
      connect(outgoing, edge.from, value, edge.to);
    }
  }

  function ports(step, field) {
    if (!step[field].length) return '';
    const input = field === 'inputs';
    const related = (input ? incoming : outgoing).get(step.nodeId);
    return `<div class="report-ports"><h3>${input ? 'Входные данные' : 'Выходные данные'}</h3><ul>${step[field].map(id => {
      const links = Array.from(related?.get(id) || [], other => {
        const target = byId.get(other);
        return `<a href="#step-${target.number}">${input ? 'из шага' : 'к шагу'} ${target.number} · ${esc(target.name)}</a>`;
      });
      return `<li>${chip(data.get(id))}<span class="port-links">${links.join('')}</span></li>`;
    }).join('')}</ul></div>`;
  }
  const nav = steps.map((s, i) =>
    `${!i || steps[i-1].processId !== s.processId ? '<li class="nav-process">' + esc(s.processName) + '</li>' : ''}
    <li><a href="#step-${s.number}"><span>${s.number}</span>${esc(s.name)}</a></li>`).join('');
  const cards = steps.map(s => `<article id="step-${s.number}" tabindex="-1" aria-labelledby="title-${s.number}">
    <header class="step-header"><span class="report-index">${s.number}</span><div><p>${esc(s.processName)}</p>
      <h2 id="title-${s.number}">${esc(s.name)}</h2></div></header>
    ${ports(s, 'inputs')}
    <div class="report-rule"><h3>Преобразование</h3><p>${esc(s.transformation?.trim() || 'Описание преобразования не задано.')}</p></div>
    ${ports(s, 'outputs')}
  </article>`).join('');
  const processCount = new Set(steps.map(s => s.processId)).size;
  document.title = report.dataName + ' · Маршрут данных';
  document.getElementById('report-subject').textContent = report.dataName;
  document.getElementById('report').innerHTML = `<div class="report-title">
    <p>${esc(report.projectName)}</p><h1>${esc(report.dataName)}</h1>
    <div class="report-meta"><span>${esc(report.direction)}</span><i></i>
    <span>${plural(steps.length, ['шаг', 'шага', 'шагов'])}</span><i></i>
    <span>${plural(processCount, ['процесс', 'процесса', 'процессов'])}</span></div>
    <p class="report-start">Выбранный блок <a href="#step-${source.number}">${esc(source.name)}</a></p></div>
    ${routeMap(steps, connections, data, report.startId)}
    <div class="report-body"><nav aria-label="Шаги маршрута"><h2>Шаги маршрута</h2><ol>${nav}</ol></nav>
    <section aria-label="Преобразования по шагам">${cards}</section></div>`;
  const articles = Array.from(document.querySelectorAll('article'));
  const links = document.querySelectorAll('nav a');
  let current = null;
  const mark = n => {
    if (current === n) return;
    current?.removeAttribute('aria-current');
    n.setAttribute('aria-current', 'step');
    current = n;
  };
  const highlight = () => {
    if (scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight) {
      mark(links[links.length - 1]);
      return;
    }
    let lo = 0, hi = articles.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (articles[mid].getBoundingClientRect().top <= 90) lo = mid;
      else hi = mid;
    }
    mark(links[lo]);
  };
  window.addEventListener('scroll', highlight, { passive: true });
  if (/^#step-\d+$/.test(location.hash)) document.querySelector(location.hash)?.scrollIntoView();
  highlight();
}

// The snapshot belongs to this report window. Refreshing or following a branch
// must not re-read a shared project that another editor may have changed.
const storageKey = 'openprocess-trace-report';
let saved;
try { saved = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
if (saved) render(saved);
else if (window.opener) {
  window.addEventListener('message', function receive(event) {
    if (event.source !== window.opener || event.origin !== location.origin || event.data?.type !== 'openprocess:trace') return;
    window.removeEventListener('message', receive);
    const report = event.data.report;
    try { sessionStorage.setItem(storageKey, JSON.stringify(report)); } catch { /* Still readable in memory. */ }
    render(report);
  });
  window.opener.postMessage('openprocess:request-trace', location.origin);
}
