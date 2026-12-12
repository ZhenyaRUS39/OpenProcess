import { esc, plural, icon } from './ui.js';

// Order the processes by actual hand-offs. A process can be revisited, so
// finish cycles in first-appearance order and draw their return arcs too.
export function groupProcesses(steps, edges) {
  const groups = new Map();
  for (const step of steps) {
    if (!groups.has(step.processId)) groups.set(step.processId, {
      id: step.processId, name: step.processName, steps: [], next: new Map(), incoming: 0,
    });
    groups.get(step.processId).steps.push(step);
  }
  for (const edge of edges) {
    const a = groups.get(edge.source.processId), b = groups.get(edge.target.processId);
    if (a === b) continue;
    if (!a.next.has(b)) {
      a.next.set(b, []);
      b.incoming++;
    }
    a.next.get(b).push(edge);
  }
  const ordered = [];
  const queue = [...groups.values()].filter(g => !g.incoming);
  while (groups.size) {
    const g = queue.shift() || groups.values().next().value;
    groups.delete(g.id);
    ordered.push(g);
    for (const target of g.next.keys()) {
      if (groups.has(target.id) && !--target.incoming) queue.push(target);
    }
  }
  return ordered;
}

function arrow(id) {
  return `<defs><marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
    <path d="M0 0 L8 4 L0 8 Z" fill="#787db9"/></marker></defs>`;
}

export function overview(groups, seed, names) {
  const cards = groups.map((g, i) => {
    const handoffs = [...g.next.values()].flat();
    const data = new Set(handoffs.flatMap(e => e.data));
    const focus = g.id === seed.processId;
    const label = data.size ? names([...data]) : names([...new Set(g.steps.flatMap(s => s.outputs))]);
    return `<button class="process-node${focus ? ' process-seed' : ''}" data-group="${i}" aria-pressed="false"
      title="${esc('Показать на карте · ' + g.name + (label ? ' · ' + label : ''))}">
      <span>${icon('layers', 14)} ${plural(g.steps.length, ['шаг', 'шага', 'шагов'])}${focus ? ' · Выбрано' : ''}</span>
      <strong>${esc(g.name)}</strong>
      ${data.size ? `<small>${esc(label)}</small>` : ''}
    </button>`;
  }).join('');
  return `<div class="process-scroll"><div class="process-map" style="--groups:${groups.length}">
    <svg aria-hidden="true"></svg>${cards}</div></div>`;
}

export function connectProcesses(root, groups, names) {
  const map = root.querySelector('.process-map');
  const svg = map.querySelector('svg');
  const cards = [...map.querySelectorAll('.process-node')];
  const arcs = groups.flatMap((group, a) => Array.from(group.next, ([target, edges]) => ({
    a, b: groups.indexOf(target), label: names([...new Set(edges.flatMap(e => e.data))]),
  })));
  const observer = new ResizeObserver(() => {
    const bounds = cards.map(el => ({
      l: el.offsetLeft, r: el.offsetLeft + el.offsetWidth, x: el.offsetLeft + el.offsetWidth / 2,
      t: el.offsetTop, b: el.offsetTop + el.offsetHeight, y: el.offsetTop + el.offsetHeight / 2,
    }));
    let lane = 0;
    svg.innerHTML = arrow('process-arrow') + arcs.map(({a, b, label}) => {
      const s = bounds[a], t = bounds[b];
      let d;
      if (b === a + 1) d = `M${s.r},${s.y} H${t.l - 2}`;
      else {
        const top = lane++ % 2 === 0;
        const side = top ? 1 : -1, dir = a < b ? 1 : -1;
        const y = top ? 10 : map.offsetHeight - 10;
        const x1 = s.x + (b % 3 - 1) * 14, x2 = t.x + (a % 3 - 1) * 14;
        d = `M${x1},${top ? s.t : s.b} V${y+side*8} q0,${-side*8} ${dir*8},${-side*8}
          H${x2-dir*8} q${dir*8},0 ${dir*8},${side*8} V${top ? t.t-2 : t.b+2}`;
      }
      return `<path d="${d}" marker-end="url(#process-arrow)"><title>${esc(label)}</title></path>`;
    }).join('');
  });
  observer.observe(map);
  return () => observer.disconnect();
}

export function routeMap(columns, edges, seed, names) {
  const w = 176, h = 77, dx = 222, dy = 99;
  const nRows = columns.reduce((max, col) => Math.max(max, col.length), 1);
  const height = nRows * dy + 50;
  const width = columns.length * dx + 8;
  const positions = new Map();
  const blocks = columns.map((column, c) => column.map((s, row) => {
    const x = 22 + c * dx, y = (height - h - (column.length - 1) * dy) / 2 + row * dy;
    positions.set(s.nodeId, {x, y: y + h / 2});
    const value = names(s.outputs.length ? s.outputs : s.inputs,s);
    const problem = s.alerts[0];
    return `<a class="map-node${s === seed ? ' map-seed' : ''}${problem ? ' has-alert' : ''}"
      style="left:${x}px;top:${y}px;width:${w}px;height:${h}px" data-number="${s.number}" data-column="${c}"
      href="#step-${s.number}" title="${esc([s.processName, s.name, value, problem?.message].filter(Boolean).join(' · '))}">
      <b>${s.number}</b><span><strong>${esc(s.name)}</strong><small>${esc(value)}</small></span>
      ${problem ? '<em aria-label="Требует проверки">!</em>' : ''}</a>`;
  }).join('')).join('');
  let skip = 0;
  const paths = edges.map(edge => {
    const a = positions.get(edge.from), b = positions.get(edge.to);
    const x = a.x + w, y = a.y;
    let d;
    if (a.x === b.x) {
      const end = b.y + 12;
      d = `M${x},${y-12} C${x+34},${y-26} ${x+34},${end+20} ${x+2},${end}`;
    } else if (b.x - a.x > dx) {
      // Long jumps stay outside every column, including taller intervening forks.
      const lower = y === height / 2 ? skip % 2 : y > height / 2;
      const offset = 9 + (skip++ % 5) * 4;
      const lane = lower ? height - offset : offset, dy = lower ? 9 : -9;
      d = `M${x},${y+dy} q14,0 14,${dy} V${lane-dy} q0,${dy} 9,${dy}
        H${b.x-25} q9,0 9,${-dy} V${b.y+dy*2} q0,${-dy} 14,${-dy}`;
    } else {
      const mid = (x + b.x) / 2;
      d = `M${x},${y} C${mid},${y} ${mid},${b.y} ${b.x-2},${b.y}`;
    }
    const title = [names(edge.data), edge.condition].filter(Boolean).join(' · ');
    return `<g class="map-edge${edge.implicit ? ' implicit' : ''}" data-to="${edge.target.number}">
      <path class="wire" d="${d}" marker-end="url(#map-arrow)"><title>${esc(title)}</title></path>
      <path class="pulse" d="${d}" pathLength="1"/></g>`;
  }).join('');
  return `<div class="map-scroll" tabindex="0" role="region" aria-label="Карта связей между шагами">
    <div class="map-plane" style="width:${width}px;height:${height}px">
    <svg width="${width}" height="${height}" aria-hidden="true">${arrow('map-arrow')}${paths}</svg>
    ${blocks}</div></div>`;
}
