import { bindGeometry } from './geometry.js';
import { notationById } from './bpmn.js';

const artifact = await fetch(new URL('./geometry.wasm', import.meta.url));
if (!artifact.ok) throw new Error('Не удалось загрузить модуль геометрии (' + artifact.status + ')');
const { instance } = await WebAssembly.instantiate(await artifact.arrayBuffer());
const { nearestPort, portPoint, routeOrthogonal, orthogonalPath } = bindGeometry(instance.exports);

const NS = 'http://www.w3.org/2000/svg';
const W = 222;
const unit = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const names = { input: 'Вход процесса', step: 'Операция', output: 'Выход процесса' };
const colors = { input: '#408d78', step: '#3b8275', output: '#97724e' };
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const xy = (p) => p.x + ' ' + p.y;
const shift = (p, side, extra) => ({ x: p.x + unit[side][0] * extra, y: p.y + unit[side][1] * extra });
const inflate = (b, d) => ({ x: b.x - d, y: b.y - d, w: b.w + d * 2, h: b.h + d * 2 });
const contains = (b, p) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h;
const color = (v, fallback) => (/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(v || '') ? v : fallback);

function el(tag, attrs = {}, parent, value) {
  const e = document.createElementNS(NS, tag);
  for (const [key, val] of Object.entries(attrs)) if (val != null) e.setAttribute(key, val);
  if (value != null) e.textContent = value;
  if (parent) parent.append(e);
  return e;
}

let fontContext;
function widthOf(value, size, bold = false) {
  fontContext ??= document.createElement('canvas').getContext('2d');
  fontContext.font = (bold ? '600 ' : '400 ') + size + 'px "Segoe UI", Arial, sans-serif';
  return fontContext.measureText(value).width;
}
function shorten(value, space, size, bold = false) {
  if (widthOf(value, size, bold) <= space) return value;
  let low = 0,
    high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (widthOf(value.slice(0, mid) + '…', size, bold) <= space) low = mid;
    else high = mid - 1;
  }
  return value.slice(0, low) + '…';
}
function wrap(value, space, size, count, bold = false) {
  const words = String(value || '')
    .trim()
    .split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && widthOf(line + ' ' + word, size, bold) > space && lines.length < count - 1) {
      lines.push(line);
      line = '';
    }
    line = line ? line + ' ' + word : word;
  }
  lines.push(line);
  return lines.map((v) => shorten(v, space, size, bold));
}
function bounds(boxes) {
  if (!boxes.length) return { x: 0, y: 0, w: 360, h: 180 };
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}
function nodeLayout(node, data, visibility) {
  const spec = notationById.get(node.bpmnType);
  const task = ['task', 'subprocess'].includes(spec?.id);
  const oval = spec?.id === 'ellipse';
  const gateway = ['exclusive', 'parallel', 'inclusive', 'eventBased'].includes(spec?.id);
  const innerTitle = task || oval;
  const w = task ? 176 : oval ? 146 : gateway ? 66 : 56;
  const h = task ? 74 : oval ? 68 : gateway ? 66 : 56;
  const contour = task ? 'rounded' : gateway ? 'diamond' : 'ellipse';
  const symbol = spec && { x: (W-w)/2, y: 0, w, h, contour };
  const title = wrap(node.name, innerTitle ? w-32 : W-32, spec ? 16 : 18, 2, true);
  const panelY = symbol ? symbol.h + 32 : 0;
  const headerH = symbol ? (innerTitle ? 0 : 14 + title.length*20) : 41+title.length*22;
  let y = panelY + headerH + 4;
  const groups = ['inputs', 'outputs'].map((field) => {
    const all = node[field] || [];
    const visible = all.filter((id) => data.has(id) && visibility[id] !== 'hide');
    const flag = field === 'inputs' ? 'collapsedInputs' : 'collapsedOutputs';
    const items = node[flag] ? [] : visible.map((id) => ({item:data.get(id), muted:visibility[id] === 'dim'}));
    const group = { field, flag, count:all.length, visible:visible.length, items, y, collapsed:!!node[flag] };
    y += 23 + items.length*18;
    return group;
  });
  return { x:node.x, y:node.y, w:W, h:y+8, node, spec, symbol, title, innerTitle, panelY, groups, headerH };
}

function drawSymbol(parent,b,fill,c) {
  const {spec,symbol:s,title}=b;
  const group = el('g',{class:'op-bpmn-symbol',transform:'translate('+s.x+' '+s.y+')'},parent);
  const outline = {class:'op-card',fill,stroke:c,'stroke-width':2};
  if (b.innerTitle) {
    if (s.contour === 'rounded') el('rect',{...outline,width:s.w,height:s.h,rx:10},group);
    else el('ellipse',{...outline,cx:s.w/2,cy:s.h/2,rx:s.w/2,ry:s.h/2},group);
    const subprocess=spec.id==='subprocess';
    const centerY=(s.h-(subprocess?13:0))/2;
    title.forEach((line,i)=>el('text',{x:s.w/2,y:centerY+(i-(title.length-1)/2)*20+5,'text-anchor':'middle',class:'op-symbol-name'},group,line));
    if (subprocess) {
      const marker=el('g',{class:'op-symbol-marker',transform:'translate('+(s.w/2-7)+' '+(s.h-18)+')',stroke:c,'stroke-width':1.6,fill:'none'},group);
      el('rect',{width:14,height:14,rx:1.5},marker);
      el('path',{d:'M7 3v8M3 7h8'},marker);
    }
  } else {
    const start=s.contour==='diamond'?2:spec.id==='end'?4:3;
    const viewport=el('svg',{width:s.w,height:s.h,viewBox:[start,start,32-2*start,32-2*start].join(' '),overflow:'visible',fill:'none',stroke:c,'stroke-width':1.2,'stroke-linejoin':'round','stroke-linecap':'round'},group);
    // These SVG fragments are the static notation catalog shared with the palette.
    viewport.innerHTML=spec.glyph;
    const outline=viewport.firstElementChild;
    outline.classList.add('op-card');
    outline.setAttribute('fill',fill);
  }
}

function glyph(parent, type, x, y) {
  const paths = {
    input: 'M3 6H13 M10 3l3 3-3 3 M4 2H2v8h2',
    output: 'M1 6h9 M7 3l3 3-3 3 M11 2h2v8h-2',
    step: 'M2 2h7v6H2z M6 10h7V4h-2',
    note: 'M2 1h7l3 3v9H2z M8 1v4h4 M4 8h6 M4 10h4',
  };
  el(
    'path',
    {
      d: paths[type] || paths.step,
      transform: 'translate(' + x + ' ' + y + ')',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    parent,
  );
}

export class Diagram {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.cb = callbacks;
    host.classList.add('op-diagram-host');
    this.svg = el(
      'svg',
      { class: 'op-diagram', role: 'group', 'aria-label': 'Схема процесса', tabindex: '0' },
      host,
    );
    this.defs = el('defs', {}, this.svg);
    this.scene = el('g', {}, this.svg);
    this.map = el(
      'svg',
      {
        class: 'op-minimap',
        role: 'button',
        tabindex: '0',
        'aria-label': 'Мини-карта. Щёлкните для перехода, нажмите Enter для обзора схемы.',
      },
      host,
    );
    this.view = { x: 0, y: 0, k: 1 };
    this.svg.addEventListener('pointerdown', (e) => this.down(e));
    this.svg.addEventListener('pointermove', (e) => this.move(e));
    this.svg.addEventListener('pointerup', (e) => this.up(e));
    this.svg.addEventListener('pointercancel', () => this.cancel());
    this.svg.addEventListener('lostpointercapture', () => {
      if (this.drag) this.cancel();
    });
    this.svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.drag) return;
        this.zoomBy(
          Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -600, 600) * 0.0018),
          this.local(e),
        );
      },
      { passive: false },
    );
    this.svg.addEventListener('keydown', (e) => {
      const field=e.target.closest('[data-field],[data-issue],[data-payload]');
      if (field && (e.key==='Enter' || e.key===' ')) {
        e.preventDefault(); e.stopPropagation();
        if (!e.repeat) this.inspect(field.dataset);
        return;
      }
      const disclosure=e.target.closest('[data-disclosure]');
      if (disclosure && (e.key==='Enter' || e.key===' ')) {
        e.preventDefault(); e.stopPropagation();
        if (!e.repeat) this.toggleDisclosure(disclosure.closest('[data-id]').dataset.id,disclosure.dataset.disclosure,true);
        return;
      }
      if (e.key === 'Escape') {
        this.cancel();
        this.pending = null;
        this.draw();
        return;
      }
      const target = e.target.closest('[data-kind]');
      if (target && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        if (this.options.mode === 'connect' && target.dataset.kind === 'node')
          this.chooseNode(target.dataset.id, { side: 'right', t: 0.5 });
        else if (e.key === 'Enter') this.cb.edit?.(target.dataset.kind, target.dataset.id);
        else if (e.shiftKey && this.options.mode === 'select' && target.dataset.kind === 'node')
          this.toggleNode(target.dataset.id);
        else this.cb.select?.(target.dataset.kind, target.dataset.id);
      }
    });
    this.svg.addEventListener('click',e=>{
      const disclosure=e.target.closest('[data-disclosure]');
      if (disclosure && e.detail===0) this.toggleDisclosure(disclosure.closest('[data-id]').dataset.id,disclosure.dataset.disclosure,true);
    });
    this.map.addEventListener('pointerdown', (e) => {
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.map.getScreenCTM().inverse());
      this.center(p);
    });
    this.map.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.fit();
    });
    this.observer = new ResizeObserver(() => {
      if (!this.process) return;
      if (this.autoFit && this.host.clientWidth > 1) this.fit();
      else this.viewport();
    });
    this.observer.observe(host);
    window.addEventListener('beforeprint', () => {
      if (this.process && this.host.clientWidth) this.preparePrint();
    });
    window.addEventListener('afterprint', () => this.printSheet?.remove());
  }
  render(process, datasets, options = {}) {
    const changed = this.process?.id !== process?.id;
    if (this.drag && (process !== this.process || options.mode !== this.options.mode)) this.cancel();
    if (changed || options.mode !== this.options?.mode) this.pending = null;
    this.process = process;
    this.data = new Map((datasets || []).map((d) => [d.id, d]));
    this.options = { visibility: {}, selection: null, trace: null, mode: 'select', ...options };
    if (changed) this.autoFit = true;
    this.draw();
    if (changed && process && this.host.clientWidth > 1) this.fit();
  }
  position() {
    return {
      x: (this.host.clientWidth / 2 - this.view.x) / this.view.k,
      y: (this.host.clientHeight / 2 - this.view.y) / this.view.k,
    };
  }
  local(event) {
    const rect = this.svg.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  world(event) {
    const p = this.local(event),
      v = this.view;
    return { x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k };
  }
  viewport() {
    const { x, y, k } = this.view;
    this.scene.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + k + ')');
    this.host.style.setProperty('--op-grid-size', Math.max(10, 20 * k) + 'px');
    this.host.style.setProperty('--op-grid-x', x + 'px');
    this.host.style.setProperty('--op-grid-y', y + 'px');
    this.updateMapWindow();
  }
  center(p) {
    this.autoFit = false;
    this.view.x = this.host.clientWidth / 2 - p.x * this.view.k;
    this.view.y = this.host.clientHeight / 2 - p.y * this.view.k;
    this.viewport();
  }
  centerOn(id) {
    const b = this.boxes?.get(id) || this.noteBoxes?.get(id) || this.sections?.get(id);
    if (b) this.center({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    else {
      const edge = this.routes?.find((r) => r.edge.id === id);
      if (edge)
        this.center(edge.labelPoint || { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2 });
    }
  }
  zoomBy(factor, anchor = { x: this.host.clientWidth / 2, y: this.host.clientHeight / 2 }) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.autoFit = false;
    const k = clamp(this.view.k * factor, 0.06, 4),
      ratio = k / this.view.k;
    this.view = {
      x: anchor.x - (anchor.x - this.view.x) * ratio,
      y: anchor.y - (anchor.y - this.view.y) * ratio,
      k,
    };
    this.viewport();
    this.cb.zoom?.(k);
  }
  fit() {
    if (!this.process || this.host.clientWidth < 2 || this.host.clientHeight < 2) return;
    const b = this.extents || bounds([]),
      w = this.host.clientWidth,
      h = this.host.clientHeight;
    const k = Math.min(
      1.3,
      (w - 2 * Math.min(32, w * 0.04)) / Math.max(1, b.w),
      (h - 2 * Math.min(58, h * 0.11)) / Math.max(1, b.h),
    );
    this.view = { x: (w - b.w * k) / 2 - b.x * k, y: (h - b.h * k) / 2 - b.y * k, k };
    this.autoFit = true;
    this.viewport();
    this.cb.zoom?.(k);
  }
  isSelected(kind, id) {
    if (kind === 'node' && this.options.selection?.kind === 'nodes')
      return this.options.selection.ids.includes(id);
    return this.options.selection?.kind === kind && this.options.selection.id === id;
  }
  selectedNodeIds() {
    const selection = this.options.selection;
    if (selection?.kind === 'nodes') return selection.ids;
    return selection?.kind === 'node' ? [selection.id] : [];
  }
  toggleNode(id) {
    const ids = this.selectedNodeIds();
    this.cb.selectNodes?.(ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]);
  }
  group(parent, kind, id, label) {
    return el(
      'g',
      {
        'data-kind': kind,
        'data-id': id,
        class: 'op-' + kind + (this.isSelected(kind, id) ? ' is-selected' : ''),
        tabindex: '0',
        role: 'button',
        'aria-label': label,
      },
      parent,
    );
  }
  draw() {
    this.scene.replaceChildren();
    this.defs.replaceChildren();
    this.map.replaceChildren();
    if (!this.process) return;
    this.host.dataset.mode = this.options.mode;
    const { nodes, edges, sections, notes } = this.process;
    this.boxes = new Map(nodes.map((n) => [n.id, nodeLayout(n, this.data, this.options.visibility)]));
    this.noteBoxes = new Map(
      (notes || []).map((n) => {
        const lines = String(n.text)
          .split(/\r?\n/)
          .flatMap((line) => wrap(line, 174, 13, Infinity));
        return [
          n.id,
          {
            x: n.x,
            y: n.y,
            w: 202,
            h: (n.style === 'text' ? 12 : 44) + lines.length * 18,
            lines,
            note: n,
          },
        ];
      }),
    );
    const drag = this.drag;
    if (drag?.delta) {
      const boxes = drag.kind === 'note' ? this.noteBoxes : this.boxes;
      for (const item of drag.items) {
        const box = boxes.get(item.id);
        box.x += drag.delta.x;
        box.y += drag.delta.y;
      }
    }
    for (const b of this.boxes.values()) {
      b.body=b.symbol ? {...b.symbol,x:b.x+b.symbol.x,y:b.y+b.symbol.y} : b;
      if (b.symbol) b.panel={x:b.x,y:b.y+b.panelY,w:b.w,h:b.h-b.panelY};
    }
    this.sections = new Map();
    const sectionsLayer = el('g', {}, this.scene);
    for (const section of sections || []) {
      const members = [...this.boxes.values()].filter((b) => b.node.section === section.id);
      if (!members.length) continue;
      const b = inflate(bounds(members), 21);
      b.y -= 22;
      b.h += 22;
      this.sections.set(section.id, b);
      this.drawSection(sectionsLayer, b, section);
    }
    const edgeLayer = el('g', {}, this.scene),
      labelLayer = el('g', {}, this.scene);
    const previous = [],
      usedLabels = [],
      laneCounts = new Map();
    this.routes = [];
    for (const edge of edges) {
      const route = this.edgeRoute(edge, laneCounts);
      if (!route) continue;
      this.drawEdge(edgeLayer, labelLayer, route, previous, usedLabels);
      this.routes.push(route);
      if (route.orthogonal) previous.push(route.points);
    }
    for (const b of this.boxes.values()) this.drawNode(this.scene, b);
    for (const b of this.noteBoxes.values()) this.drawNote(this.scene, b);
    const selected = this.routes.find((r) => this.isSelected('edge', r.edge.id));
    if (selected)
      for (const [end, p] of [
        ['from', selected.a],
        ['to', selected.b],
      ]) {
        const g = el(
          'g',
          { class: 'op-end', 'data-end': end, 'data-edge': selected.edge.id },
          this.scene,
        );
        el('title', {}, g, 'Перетащить конец связи');
        el('circle', { cx: p.x, cy: p.y, r: 12, fill: 'transparent' }, g);
        el(
          'circle',
          { cx: p.x, cy: p.y, r: 5.5, fill: 'white', stroke: '#4c5dd3', 'stroke-width': 2.5 },
          g,
        );
      }
    if (drag?.type === 'wire' && drag.point) this.drawWire(drag);
    if (drag?.rect) el('rect', { ...drag.rect, class: 'op-selection-rect' }, this.scene);
    this.extents = bounds([
      ...this.boxes.values(),
      ...this.sections.values(),
      ...this.noteBoxes.values(),
      ...usedLabels,
      ...this.routes.flatMap((r) => r.points.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 }))),
    ]);
    this.drawMap();
    this.viewport();
  }
  drawSection(parent, b, s) {
    const g = this.group(parent, 'section', s.id, s.name),
      c = color(s.color, '#8490b4');
    el(
      'rect',
      {
        x: b.x,
        y: b.y,
        width: b.w,
        height: b.h,
        rx: 14,
        fill: c,
        'fill-opacity': 0.045,
        stroke: c,
        'stroke-opacity': 0.65,
        'stroke-dasharray': '5 5',
        'stroke-width': 1.5,
        'pointer-events': 'stroke',
      },
      g,
    );
    const heading = el('g', { transform: 'translate(' + (b.x + 13) + ' ' + (b.y + 10) + ')' }, g);
    el(
      'rect',
      {
        x: 0,
        y: 0,
        width: Math.min(b.w - 26, widthOf(s.name, 12, true) + 35),
        height: 21,
        rx: 5,
        fill: '#fff',
        'fill-opacity': 0.95,
      },
      heading,
    );
    el(
      'path',
      { d: 'M4 5h5m4 0h3v3m0 3v4h-4m-3 0H4v-5', fill: 'none', stroke: c, 'stroke-width': 1.3 },
      heading,
    );
    el(
      'text',
      { x: 21, y: 15, class: 'op-section-title' },
      heading,
      shorten(s.name, b.w - 57, 12, true),
    );
  }
  // Diagnostics may finish while a keyboard user is on a port. Leave the scene and its focus intact.
  updateIssues(issues) {
    this.options.issues = issues;
    for (const g of this.scene.querySelectorAll('.op-node')) {
      const box = this.boxes.get(g.dataset.id);
      if (!box) continue;
      g.querySelector('.op-issue')?.remove();
      this.drawIssue(g,box);
    }
  }
  drawIssue(g,b) {
    const issue = this.options.issues?.get(b.node.id);
    if (!issue) return;
    const badge = el('g',{class:'op-issue',role:'button',tabindex:0,'data-issue':issue.id,
      'aria-label':issue.message,transform:'translate('+(W-45)+' '+(b.symbol ? b.panelY : 13)+')'},g);
    el('title',{},badge,issue.message);
    el('circle',{r:10,fill:issue.level==='error'?'#ba3347':'#a45510'},badge);
    el('text',{y:4,'text-anchor':'middle'},badge,'!');
  }
  drawNode(parent, b) {
    const n = b.node,
      c = color(n.color, colors[n.kind] || colors.step);
    const g = this.group(parent, 'node', n.id, n.name);
    g.setAttribute('transform', 'translate(' + b.x + ' ' + b.y + ')');
    if (this.options.trace && !this.options.trace.nodes?.has(n.id)) g.classList.add('op-untraced');
    if (this.options.trace?.nodes?.has(n.id)) g.classList.add('op-traced');
    if (this.pending?.id === n.id || this.drag?.snap?.id === n.id) g.classList.add('op-target');
    g.style.setProperty('--node-color', c);
    el('title', {}, g, [n.name, n.transformation].filter(Boolean).join('\n'));
    const fill = color(n.fill, '#ffffff');
    const hex =
      fill.length === 4
        ? fill
            .slice(1)
            .split('')
            .map((c) => c + c)
            .join('')
        : fill.slice(1);
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    if (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 < 140) g.classList.add('op-dark-fill');
    const shapeAttrs = { class: 'op-card', fill, stroke: '#cbd0d6', 'stroke-width': 1.25 };
    if (b.symbol) {
      g.dataset.bpmnType=b.spec.id;
      g.setAttribute('aria-label',b.spec.name+' · '+n.name);
      drawSymbol(g,b,fill,c);
      el('rect',{class:'op-data-panel',x:0,y:b.panelY,width:W,height:b.h-b.panelY,rx:7,fill:'#ffffff',stroke:'#d8dde5','stroke-width':1},g);
      if (!b.innerTitle) b.title.forEach((line,i)=>el('text',{x:W/2,y:b.panelY+20+i*20,'text-anchor':'middle',class:'op-external-name'},g,line));
    } else {
      if (n.shape === 'cut') {
        el('path',{...shapeAttrs,d:`M12 0 H${W-2} Q${W} 0 ${W} 3 V${b.h-12} L${W-12} ${b.h} H2 Q0 ${b.h} 0 ${b.h-3} V12 Z`},g);
      } else el('rect',{...shapeAttrs,width:W,height:b.h,rx:n.shape==='round'?24:9},g);
      const icon=el('g',{class:'op-node-icon',color:c},g);
      el('rect',{x:15,y:11,width:24,height:23,rx:6,fill:c,'fill-opacity':.13},icon);
      glyph(icon,n.kind,20,16);
      el('text',{x:46,y:26.8,class:'op-node-kind',fill:c},g,(names[n.kind]||names.step).toUpperCase());
      b.title.forEach((line,i)=>el('text',{x:15,y:54+i*22,class:'op-node-title'},g,line));
      el('line',{x1:1,y1:b.headerH,x2:W-1,y2:b.headerH,stroke:'#e6e8ec'},g);
    }
    const number = this.options.trace?.numbers?.get(n.id);
    if (number !== undefined) {
      const badge = el('g', { class:'op-trace-number',
        transform:'translate(' + (W - 18) + ' ' + (b.symbol ? b.panelY : 13) + ')' }, g);
      const w = Math.max(23, 10 + String(number).length * 8);
      el('rect', { x:-w/2,y:-10,width:w,height:21,rx:7 }, badge);
      el('text', { y:4,'text-anchor':'middle' }, badge, String(number));
      el('title', {}, badge, 'Шаг ' + number);
    }
    this.drawIssue(g,b);
    for (const group of b.groups) {
      const label=group.field==='inputs'?'Вход':'Выход';
      const count=group.count===group.visible?String(group.count):group.visible+' / '+group.count;
      const toggle=el('g',{class:'op-disclosure',transform:'translate(7 '+group.y+')',
        'data-disclosure':group.field,role:'button',tabindex:'0','aria-label':label+' · '+count,'aria-expanded':!group.collapsed},g);
      el('title',{},toggle,(group.collapsed?'Развернуть':'Свернуть')+' · '+label);
      el('rect',{width:W-14,height:23,rx:4,fill:'transparent'},toggle);
      el('path',{class:'op-disclosure-arrow',d:group.collapsed?'m6 7 4 4-4 4':'m4 9 4 4 4-4',fill:'none','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round'},toggle);
      el('text',{x:19,y:15,class:'op-io-key'},toggle,label.toUpperCase());
      el('text',{x:W-25,y:15,'text-anchor':'end',class:'op-io-count'},toggle,count);
      group.items.forEach(({item,muted},i)=>{
        const y=group.y+35+i*18;
        const step = this.options.trace?.byNode?.get(n.id);
        const active = step?.[group.field].includes(item.id);
        const row=el('g',{opacity:muted || (step && !active) ? .36 : 1, class:'op-data-field'+(active?' active':''),
          'data-field':item.id,'data-owner':n.id,'data-side':group.field,role:'button',tabindex:0,
          'aria-label':label+' · '+item.name},g);
        el('title',{},row,item.name+' · Проследить данные');
        el('rect',{x:18,y:y-13,width:W-30,height:17,rx:4,fill:'transparent'},row);
        el('circle',{cx:30,cy:y-4.5,r:3.5,fill:color(item.color,'#8794a4')},row);
        el('text',{x:42,y,class:'op-data-value'},row,shorten(item.name,W-54,13));
      });
    }
    for (const side of Object.keys(unit)) {
      const p = portPoint(b.symbol || { x: 0, y: 0, w: W, h: b.h }, { side, t: 0.5 });
      const port = el('g', { class: 'op-port', 'data-port': side, 'data-node': n.id }, g);
      el('title', {}, port, 'Потяните, чтобы создать связь');
      el('circle', { cx: p.x, cy: p.y, r: 10, fill: 'transparent' }, port);
      el('circle', { cx: p.x, cy: p.y, r: 4.5, fill: 'white', stroke: c, 'stroke-width': 2 }, port);
    }
  }
  drawNote(parent, b) {
    const g = this.group(parent, 'note', b.note.id, b.note.text);
    g.setAttribute('transform', 'translate(' + b.x + ' ' + b.y + ')');
    const plain = b.note.style === 'text';
    el(
      'rect',
      {
        class: 'op-note-box',
        width: b.w,
        height: b.h,
        rx: 8,
        fill: plain ? 'transparent' : '#fff9e7',
        stroke: plain ? 'transparent' : '#d8bd76',
        'stroke-width': 1.25,
      },
      g,
    );
    if (!plain) {
      const icon = el('g', { color: '#967625' }, g);
      glyph(icon, 'note', 12, 10);
      el('text', { x: 34, y: 21, class: 'op-node-kind', fill: '#8b6a27' }, g, 'ЗАМЕТКА');
    }
    b.lines.forEach((line, i) => {
      const text = el(
        'text',
        { x: plain ? 4 : 14, y: (plain ? 18 : 43) + i * 18, class: 'op-note-line' },
        g,
        line,
      );
      text.style.fill = color(b.note.color, '#354251');
    });
    el('title', {}, g, b.note.text);
  }
  edgeRoute(edge, laneCounts) {
    const visibility = this.options.visibility;
    const ids = (edge.data || []).filter((id) => this.data.has(id) && visibility[id] !== 'hide');
    if (edge.data?.length && !ids.length) return null;
    const port = (value, side) => (value && Object.hasOwn(unit, value.side) ? value : { side, t: 0.5 });
    const fp = port(edge.fromPort, 'right'),
      tp = port(edge.toPort, 'left');
    const free = (p) =>
      p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { ...p, w: 0, h: 0 } : null;
    const from = this.boxes.get(edge.from)?.body || free(edge.fromPoint),
      to = this.boxes.get(edge.to)?.body || free(edge.toPoint);
    if (!from || !to) return null;
    const a = portPoint(from, fp),
      b = portPoint(to, tp);
    let points = [a, b],
      path;
    const orthogonal = !['curve', 'straight'].includes(edge.style);
    if (orthogonal) {
      const ends = [
        [edge.from, fp.side, fp.t, a.x, a.y],
        [edge.to, tp.side, tp.t, b.x, b.y],
      ];
      const key = JSON.stringify(ends.map((end) => JSON.stringify(end)).sort());
      const lane = laneCounts.get(key) || 0;
      laneCounts.set(key, lane + 1);
      points = routeOrthogonal(
        from,
        fp,
        to,
        tp,
        [...this.boxes.values()].flatMap(box=>box.body===from || box.body===to ? (box.panel?[box.panel]:[]) : [box]),
        lane,
      );
    } else if (edge.style === 'curve') {
      const offset = clamp(dist(a, b) / 2, 34, 180),
        c1 = shift(a, fp.side, offset),
        c2 = shift(b, tp.side, offset);
      path = 'M ' + xy(a) + ' C ' + xy(c1) + ' ' + xy(c2) + ' ' + xy(b);
      points = [
        a,
        ...[0.25, 0.5, 0.75].map((t) => {
          const coord = (key) =>
            (1 - t) ** 3 * a[key] +
            3 * (1 - t) ** 2 * t * c1[key] +
            3 * (1 - t) * t * t * c2[key] +
            t ** 3 * b[key];
          return { x: coord('x'), y: coord('y') };
        }),
        b,
      ];
    } else path = 'M ' + xy(a) + ' L ' + xy(b);
    return {
      edge,
      ids,
      points,
      a,
      b,
      path,
      orthogonal,
      muted: ids.length > 0 && ids.every((id) => visibility[id] === 'dim'),
    };
  }
  drawEdge(layer, labels, r, previous, usedLabels) {
    const { edge } = r;
    const traced = this.options.trace?.payloads?.get(edge.id);
    const ids = traced ? r.ids.filter(id => traced.includes(id)) : r.ids;
    const c = color(edge.color, '#73839a'),
      isTrace = this.options.trace?.edges?.has(edge.id) && ids.length;
    const selected = this.isSelected('edge', edge.id),
      ink = selected ? '#4c5ed5' : isTrace ? '#545fc3' : c;
    const width = clamp(Number(edge.width) || 2, 1, 12);
    const name = typeof edge.name === 'string' ? edge.name.trim() : '';
    const condition = typeof edge.condition === 'string' ? edge.condition.trim() : '';
    const payload = ids.map((id) => this.data.get(id).name).join(', ');
    const tooltip = [
      name,
      payload && (name || condition ? 'Данные · ' + payload : payload),
      condition && 'Условие · ' + condition,
    ].filter(Boolean).join('\n') || 'Связь';
    const line = this.group(layer, 'edge', edge.id, tooltip === 'Связь' ? tooltip : 'Связь · ' + tooltip);
    const muted = (this.options.trace && !isTrace) || r.muted;
    if (muted && !selected) line.setAttribute('opacity', '.25');
    el('title', {}, line, tooltip);
    const d = r.path || orthogonalPath(r.points, previous);
    r.path = d;
    const marker = 'op-arrow-' + ink.slice(1);
    if (!this.defs.querySelector('#' + marker)) {
      const m = el(
        'marker',
        {
          id: marker,
          viewBox: '0 0 9 10',
          refX: 8.5,
          refY: 5,
          markerWidth: 10,
          markerHeight: 10,
          orient: 'auto',
          markerUnits: 'userSpaceOnUse',
        },
        this.defs,
      );
      el('path', { d: 'M0 0 9 5 0 10 2.5 5Z', fill: ink }, m);
    }
    if (selected || isTrace)
      el(
        'path',
        { d, fill: 'none', stroke: ink, 'stroke-width': width + 6, 'stroke-opacity': 0.13 },
        line,
      );
    el(
      'path',
      {
        d,
        class: 'op-edge-ink',
        fill: 'none',
        stroke: ink,
        'stroke-width': width,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'marker-end': 'url(#' + marker + ')',
      },
      line,
    );
    el(
      'path',
      {
        d,
        class: 'op-edge-hit',
        stroke: 'transparent',
        'stroke-width': 16,
        fill: 'none',
        'pointer-events': 'stroke',
      },
      line,
    );
    if (!name && !ids.length) return;
    const nameLines = name ? wrap(name, 174, 12, 3, true) : [];
    const abbreviated = ids.length ? shorten(
      this.data.get(ids[0]).name + (ids.length > 1 ? ' +' + (ids.length - 1) : ''),
      162,
      12,
    ) : '';
    const w = Math.max(
      abbreviated ? widthOf(abbreviated, 12) + 22 : 0,
      ...nameLines.map(text => widthOf(text, 12, true) + 16),
    );
    const h = 21 + 15 * (nameLines.length + (abbreviated ? 1 : 0) - 1);
    const candidates = [];
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1],
        b = r.points[i];
      for (const t of [0.5, 0.3, 0.7]) {
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        candidates.push({
          x: p.x - w / 2,
          y: p.y - h / 2,
          w,
          h,
          weight: Math.min(dist(a, b), w * 1.5) - Math.abs(t - 0.5) * 20,
        });
      }
    }
    const overlap = (b, o) =>
      Math.max(0, Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x)) *
      Math.max(0, Math.min(b.y + b.h, o.y + o.h) - Math.max(b.y, o.y));
    const nodeBounds = [...this.boxes.values()].flatMap(b => name && b.panel ? [b.body, b.panel] : [b]);
    const occupied = [...nodeBounds, ...this.noteBoxes.values(), ...usedLabels].map((b) =>
      inflate(b, 3),
    );
    for (const b of candidates) b.score = b.weight - occupied.reduce((n, o) => n + overlap(b, o), 0);
    let spot = candidates.sort((a, b) => b.score - a.score)[0];
    if (!spot) return;
    const onLine = {x:spot.x+w/2, y:spot.y+h/2};
    if (name && occupied.some(o => overlap(spot, o) > 0)) {
      // Preserve imported decision labels even when nearby symbols leave no room on the line.
      const offsets = [];
      for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
        for (const dir of [-1, 1]) {
          const shifted = {...spot};
          const ordered = [...occupied].sort((a,b) => dir > 0 ? a[axis]-b[axis] : b[axis]+b[size]-a[axis]-a[size]);
          for (const box of ordered) {
            if (overlap(shifted, box) > 0) shifted[axis] = dir > 0 ? box[axis]+box[size]+2 : box[axis]-shifted[size]-2;
          }
          offsets.push(shifted);
        }
      }
      const original = spot;
      spot = offsets.sort((a,b) => dist(a, original)-dist(b, original))[0];
    } else if (!name && occupied.some(o => overlap(spot, o) > spot.w*spot.h*.19)) return;
    usedLabels.push(spot);
    r.labelPoint = { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 };
    const group = el(
      'g',
      {
        'data-kind': 'edge',
        'data-id': edge.id,
        class: 'op-edge-label',
        opacity: muted && !selected ? 0.3 : 1,
      },
      labels,
    );
    el('title', {}, group, tooltip);
    if (dist(onLine, r.labelPoint) > 1) {
      el('line',{x1:onLine.x,y1:onLine.y,x2:r.labelPoint.x,y2:r.labelPoint.y,stroke:'#8b97a8','stroke-width':1,'stroke-dasharray':'3 3'},group);
    }
    el(
      'rect',
      {
        x: spot.x,
        y: spot.y,
        width: w,
        height: h,
        rx: 5,
        fill: '#fcfcfd',
        stroke: '#d6dbe2',
        'stroke-width': 1,
      },
      group,
    );
    nameLines.forEach((text, i) => {
      el('text', {x:spot.x+8, y:spot.y+14.7+i*15, class:'op-edge-caption op-flow-name'}, group, text);
    });
    if (abbreviated) {
      const y = spot.y + 14.7 + nameLines.length*15;
      el('rect', {x:spot.x,y:y-13,width:w,height:17,fill:'transparent','data-payload':edge.id,
        'data-field':ids[0],role:'button',tabindex:0,'aria-label':payload},group);
      el('circle', {cx:spot.x+8, cy:y-4.2, r:2.8, fill:color(this.data.get(ids[0]).color,c)}, group);
      el('text', {x:spot.x+15, y, class:'op-edge-caption'}, group, abbreviated);
    }
  }
  drawMap() {
    if (this.boxes.size + this.noteBoxes.size === 0) {
      this.map.style.display = 'none';
      return;
    }
    this.map.style.removeProperty('display');
    const b = inflate(this.extents, Math.max(this.extents.w * 0.045, 25));
    this.map.setAttribute('viewBox', [b.x, b.y, b.w, b.h].join(' '));
    for (const section of this.sections.values())
      el(
        'rect',
        { x: section.x, y: section.y, width: section.w, height: section.h, fill: '#f0edf8' },
        this.map,
      );
    for (const r of this.routes)
      el('path', { d: r.path, stroke: '#929dac', 'stroke-width': 6, fill: 'none' }, this.map);
    for (const box of this.boxes.values()) {
      const {x,y,w,h,contour}=box.body, attrs={fill:color(box.node.color,'#8794a4'),'fill-opacity':.75};
      if (contour==='ellipse') el('ellipse',{...attrs,cx:x+w/2,cy:y+h/2,rx:w/2,ry:h/2},this.map);
      else if (contour==='diamond') el('path',{...attrs,d:`M ${x+w/2} ${y} l ${w/2} ${h/2} -${w/2} ${h/2} -${w/2} -${h/2} Z`},this.map);
      else el('rect',{...attrs,x,y,width:w,height:h,rx:10},this.map);
      if (box.panel) el('rect',{x:box.panel.x,y:box.panel.y,width:box.panel.w,height:box.panel.h,rx:6,fill:'#dfe3e8'},this.map);
    }
    for (const box of this.noteBoxes.values())
      el('rect', { x: box.x, y: box.y, width: box.w, height: box.h, rx: 7, fill: '#d9c780' }, this.map);
    this.mapWindow = el(
      'rect',
      {
        fill: '#5565bc',
        'fill-opacity': 0.025,
        stroke: '#7585c9',
        'stroke-width': 1,
        'vector-effect': 'non-scaling-stroke',
      },
      this.map,
    );
  }
  updateMapWindow() {
    if (!this.mapWindow) return;
    const { x, y, k } = this.view;
    const attrs = {
      x: -x / k,
      y: -y / k,
      width: this.host.clientWidth / k,
      height: this.host.clientHeight / k,
    };
    for (const [key, val] of Object.entries(attrs)) this.mapWindow.setAttribute(key, val);
  }
  snap(point) {
    const boxes = [...this.boxes.values()].reverse();
    const box =
      boxes.find((b) => contains(b.body, point)) ||
      boxes.find((b) => contains(inflate(b.body, 12 / this.view.k), point));
    if (!box) return null;
    const port = nearestPort(box.body, point);
    return { id: box.node.id, port, p: portPoint(box.body, port) };
  }
  toggleDisclosure(id, field, refocus=false) {
    const group=this.boxes.get(id)?.groups.find(g=>g.field===field);
    if (!group) return;
    const node=this.boxes.get(id).node;
    this.lastClick=null;
    this.cb.change?.(()=>{node[group.flag]=!node[group.flag];},{preserveTrace:true});
    if (refocus) this.scene.querySelector('[data-kind="node"][data-id="'+CSS.escape(id)+'"] [data-disclosure="'+field+'"]')?.focus({preventScroll:true});
  }
  beginConnection(nodeId) {
    if (!this.boxes?.has(nodeId)) return false;
    this.pending={id:nodeId,port:{side:'right',t:.5}};
    this.draw();
    return true;
  }
  chooseNode(id, port) {
    if (!this.pending) {
      this.pending = { id, port };
      this.cb.select?.('node', id);
      this.draw();
      return;
    }
    const source = this.pending;
    this.pending = null;
    this.draw();
    this.cb.connect?.(source.id, id, source.port, port);
  }
  inspect({field,owner,side,issue,payload}) {
    if (issue) this.cb.issue?.(issue);
    else this.cb.inspect?.(field,owner,side,payload);
  }
  down(e) {
    if (!this.process || this.drag || e.button > 1) return;
    const target = e.target.closest('[data-kind]'),
      p = this.world(e),
      local = this.local(e);
    const endpoint = e.target.closest('[data-end]'),
      port = e.target.closest('[data-port]');
    const disclosure=e.target.closest('[data-disclosure]');
    const mode = this.options.mode;
    let state;
    if (mode === 'pan' || e.button === 1 || e.altKey) state = { type: 'pan', origin: { ...this.view } };
    else if (disclosure) state={type:'disclose',id:target.dataset.id,field:disclosure.dataset.disclosure};
    else if (mode==='place' && !target && !endpoint && !port) state={type:'place'};
    else if (endpoint) {
      const route = this.routes.find((r) => r.edge.id === endpoint.dataset.edge);
      const end = endpoint.dataset.end;
      if (route)
        state = { type: 'wire', edge: route.edge, end, fixed: end === 'from' ? route.b : route.a };
    } else if (port) {
      const id = port.dataset.node,
        fromPort = { side: port.dataset.port, t: 0.5 };
      state = { type: 'wire', id, fromPort, fixed: portPoint(this.boxes.get(id).body, fromPort) };
    } else if (target) {
      const { kind, id } = target.dataset;
      if (mode === 'connect' && kind === 'node')
        state = { type: 'choose', id, port: nearestPort(this.boxes.get(id).body, p) };
      else if (mode === 'select' && kind === 'node' && e.shiftKey) state = { type: 'toggle', id };
      else if (kind === 'node' || kind === 'note' || (kind === 'section' && mode === 'select')) {
        let items;
        if (kind === 'section') items = this.process.nodes.filter(n => n.section === id);
        else if (kind === 'note') items = [this.noteBoxes.get(id).note];
        else if (this.isSelected(kind, id)) items = this.selectedNodeIds().map(i => this.boxes.get(i).node);
        else items = [this.boxes.get(id).node];
        state = { type: 'move', kind, id, items };
      } else state = { type: 'select', kind, id };
    } else if (mode === 'select' && e.shiftKey) state = { type: 'marquee' };
    else state = { type: 'pan', origin: { ...this.view }, clear: true };
    if (!state) return;
    if (mode === 'select' && ['move','select'].includes(state.type))
      state.fieldTarget = e.target.closest('[data-field],[data-issue]')?.dataset;
    e.preventDefault();
    this.drag = { ...state, local, p, pointerId: e.pointerId };
    this.svg.setPointerCapture(e.pointerId);
    if (state.type === 'pan') this.host.classList.add('op-panning');
    if (state.kind && !this.isSelected(state.kind, state.id)) this.cb.select?.(state.kind, state.id);
  }
  move(e) {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    const local = this.local(e),
      point = this.world(e);
    if (!d.moved && dist(local, d.local) < 4) return;
    d.moved = true;
    if (d.type === 'pan') {
      this.autoFit = false;
      this.view.x = d.origin.x + local.x - d.local.x;
      this.view.y = d.origin.y + local.y - d.local.y;
      this.viewport();
    } else if (d.type === 'move') {
      d.delta = {
        x: Math.round((local.x - d.local.x) / this.view.k),
        y: Math.round((local.y - d.local.y) / this.view.k),
      };
      this.drawSoon();
    } else if (d.type === 'marquee') {
      d.rect = { x: Math.min(point.x, d.p.x), y: Math.min(point.y, d.p.y),
        width: Math.abs(point.x - d.p.x), height: Math.abs(point.y - d.p.y) };
      this.drawSoon();
    } else if (d.type === 'wire' || d.type === 'choose') {
      if (d.type === 'choose') {
        d.type = 'wire';
        d.fromPort = d.port;
        d.fixed = portPoint(this.boxes.get(d.id).body, d.port);
      }
      d.point = point;
      d.snap = this.snap(point);
      this.drawSoon();
    }
  }
  drawSoon() {
    if (!this.animation)
      this.animation = requestAnimationFrame(() => {
        this.animation = 0;
        this.draw();
      });
  }
  drawWire(d) {
    const p = d.snap?.p || d.point;
    if (!p) return;
    const g = el('g', { class: 'op-ghost', 'pointer-events': 'none' }, this.scene);
    el(
      'line',
      {
        x1: d.fixed.x,
        y1: d.fixed.y,
        x2: p.x,
        y2: p.y,
        stroke: '#5b67cb',
        'stroke-width': 2,
        'stroke-dasharray': '5 4',
      },
      g,
    );
    el(
      'circle',
      { cx: p.x, cy: p.y, r: d.snap ? 7 : 5, fill: 'white', stroke: '#5868d0', 'stroke-width': 2.2 },
      g,
    );
  }
  cancel() {
    if (!this.drag) return;
    const id = this.drag.pointerId;
    this.drag = null;
    if (this.svg.hasPointerCapture(id)) this.svg.releasePointerCapture(id);
    this.host.classList.remove('op-panning');
    this.draw();
  }
  up(e) {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    this.move(e);
    this.drag = null;
    if (this.svg.hasPointerCapture(e.pointerId)) this.svg.releasePointerCapture(e.pointerId);
    this.host.classList.remove('op-panning');
    if (d.type==='disclose') {
      if (!d.moved) this.toggleDisclosure(d.id,d.field);
      return;
    }
    if (d.type==='place') {
      if (!d.moved) this.cb.place?.(d.p);
      return;
    }
    if (d.type === 'wire' && d.moved) {
      const target = d.snap,
        point = d.point;
      this.pending = null;
      if (d.edge) {
        const edge = d.edge,
          end = d.end;
        this.cb.change?.(() => {
          edge[end] = target?.id || null;
          if (target) {
            edge[end + 'Port'] = target.port;
            delete edge[end + 'Point'];
            const node = this.process.nodes.find((n) => n.id === target.id),
              field = end === 'from' ? 'outputs' : 'inputs';
            node[field] = [...new Set([...(node[field] || []), ...(edge.data || [])])];
          } else edge[end + 'Point'] = { x: Math.round(point.x), y: Math.round(point.y) };
        });
      } else if (target) this.cb.connect?.(d.id, target.id, d.fromPort, target.port);
    } else if (d.type === 'wire' && !d.edge && this.options.mode === 'connect') {
      this.chooseNode(d.id, d.fromPort);
    } else if (d.type === 'choose') this.chooseNode(d.id, d.port);
    else if (d.delta) {
      this.lastClick = null;
      this.cb.change?.(() => {
        for (const item of d.items) {
          item.x += d.delta.x;
          item.y += d.delta.y;
        }
      }, { preserveTrace: true });
    } else if (d.type === 'toggle' && !d.moved) {
      this.lastClick = null;
      this.toggleNode(d.id);
    } else if (d.rect) {
      const r = d.rect, ids = new Set(this.selectedNodeIds());
      for (const [id, box] of this.boxes)
        if (box.x <= r.x + r.width && box.x + box.w >= r.x &&
            box.y <= r.y + r.height && box.y + box.h >= r.y) ids.add(id);
      this.cb.selectNodes?.([...ids]);
    } else if (!d.moved && d.clear) {
      this.pending = null;
      this.cb.select?.(null, null);
    } else if (!d.moved && ['move', 'select'].includes(d.type)) {
      if (d.fieldTarget) {
        this.lastClick = null;
        this.inspect(d.fieldTarget);
        return;
      }
      const kind = d.kind,
        now = e.timeStamp;
      if (kind === 'node' && this.options.selection?.kind === 'nodes') this.cb.select?.(kind, d.id);
      if (
        this.lastClick?.id === d.id &&
        this.lastClick.kind === kind &&
        now - this.lastClick.time < 450
      ) {
        this.cb.edit?.(kind, d.id);
        this.lastClick = null;
      } else this.lastClick = { id: d.id, kind, time: now };
    }
    this.draw();
  }
  preparePrint() {
    this.printSheet?.remove();
    const page = document.createElement('section');
    page.className = 'op-print';
    const title = document.createElement('h1');
    title.textContent = this.process.name;
    page.append(title);
    const b = inflate(this.extents, 16),
      svg = el(
        'svg',
        {
          class: 'op-print-svg',
          viewBox: [b.x, b.y, b.w, b.h].join(' '),
          preserveAspectRatio: 'xMidYMid meet',
        },
        page,
      );
    const defs = this.defs.cloneNode(true),
      scene = this.scene.cloneNode(true);
    for (const marker of defs.querySelectorAll('[id]')) marker.id += '-print';
    for (const ink of scene.querySelectorAll('[marker-end]'))
      ink.setAttribute('marker-end', ink.getAttribute('marker-end').replace(')', '-print)'));
    scene.removeAttribute('transform');
    for (const element of scene.querySelectorAll('.op-port,.op-end,.op-edge-hit,.op-ghost'))
      element.remove();
    svg.append(defs, scene);
    document.body.append(page);
    this.printSheet = page;
  }
  print() {
    if (this.process) {
      this.preparePrint();
      window.print();
    }
  }
}
