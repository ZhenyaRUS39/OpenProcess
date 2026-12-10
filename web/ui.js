const paths = {
  brand: '<path d="M6 4h12v5h-5v6H6z"/><path d="M12 15h6v5H6v-5"/>',
  flow: '<rect x="2" y="9" width="5" height="6" rx="1.4"/><rect x="16" y="3" width="6" height="6" rx="1.4"/><rect x="16" y="15" width="6" height="6" rx="1.4"/><path d="M7 12h4V6h5m-5 6v6h5"/>',
  folder: '<path d="M3 6a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3.5"/><path d="M4 5v13c0 5 16 5 16 0V5M4 12c0 5 16 5 16 0"/>',
  route:
    '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 6h8a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  cursor: '<path d="m5 3 14 10-7 1-3 7z"/>',
  hand: '<path d="M8 13V7a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v7c0 4-2 6-6 6h-2c-2 0-3-1-4-3l-4-5a1.5 1.5 0 0 1 2-2z"/>',
  connect: '<circle cx="4" cy="16" r="2"/><path d="M6 16h4V8h9m-3-3 3 3-3 3"/>',
  block: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 10h8m-8 4h5"/>',
  layout:
    '<rect x="2" y="9" width="5" height="6" rx="1"/><rect x="16" y="3" width="6" height="6" rx="1"/><rect x="16" y="15" width="6" height="6" rx="1"/><path d="M9 12h3m-1-2 2 2-2 2"/>',
  fit: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  undo: '<path d="m8 4-5 5 5 5M4 9h10a6 6 0 0 1 0 12"/>',
  redo: '<path d="m16 4 5 5-5 5m4-5H10a6 6 0 0 0 0 12"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  dim: '<circle cx="12" cy="12" r="8"/><path fill="currentColor" d="M12 4a8 8 0 0 1 0 16z"/>',
  hide: '<path d="m3 3 18 18M9 5.5c1-.4 2-.5 3-.5 6 0 10 7 10 7a22 22 0 0 1-3 4m-3 2c-1 .6-3 1-4 1-6 0-10-7-10-7s2-3 4-5"/>',
  export: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  wiki: '<path d="M3 4c4-1 6 0 9 2 3-2 5-3 9-2v14c-4-1-6 0-9 2-3-2-5-3-9-2zM12 6v14"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  note: '<path d="M4 5h16M12 5v15m-4 0h8"/>',
  section: '<rect x="3" y="4" width="18" height="16" rx="2" stroke-dasharray="3 3"/>',
  sliders:
    '<path d="M3 7h7m4 0h7M3 17h12m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="17" cy="17" r="2"/>',
  edit: '<path d="m4 16-1 5 5-1L20 8l-4-4zM13 7l4 4"/>',
  trash: '<path d="M3 6h18M8 6V3h8v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  link: '<path d="m10 8 3-3a4 4 0 0 1 6 6l-3 3m-2 2-3 3a4 4 0 0 1-6-6l3-3m1 6 6-6"/>',
  code: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5m-4-14-2 18"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12m-6-6h18"/>',
  print: '<path d="M7 8V3h10v5M7 17H3V9h18v8h-4"/><path d="M7 14h10v7H7z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .4-1 1.5-1 2m0 3h.01"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  server:
    '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',
  arrow: '<path d="M3 12h17m-6-6 6 6-6 6"/>',
  spark: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  external: '<path d="M13 4h7v7m0-7L10 14m-1-9H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
};

export function icon(name, size = 18) {
  return `<svg class="icon" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`;
}
export const esc = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#69768d');
export const plural = (n, [one, few, many]) =>
  n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? one :
    n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
export function button(action, label, glyph, style = '') {
  return `<button type="button" data-action="${action}" class="btn ${style}" title="${esc(label)}">${icon(glyph)}<span>${esc(label)}</span></button>`;
}
export function tool(action, label, glyph, extra = '') {
  return `<button type="button" data-action="${action}" class="iconbtn ${extra}" aria-label="${esc(label)}" title="${esc(label)}">${icon(glyph)}</button>`;
}
export function chip(d) {
  return `<span class="chip" style="--sw:${safeColor(d.color)}"><i></i>${esc(d.name)}</span>`;
}
export function checked(form, name) {
  return new FormData(form).getAll(name).map(String);
}
export function dataChecks(list, selected = [], name = 'data') {
  return list.length
    ? `<div class="checklist">${list.map((d) => `<label><input type="checkbox" name="${name}" value="${esc(d.id)}" ${selected.includes(d.id) ? 'checked' : ''}>${chip(d)}</label>`).join('')}</div>`
    : '<p class="muted">В каталоге пока нет данных.</p>';
}
export function options(list, value, placeholder) {
  return (
    (placeholder === undefined ? '' : `<option value="">${esc(placeholder)}</option>`) +
    list
      .map(
        (o) =>
          `<option value="${esc(o.id)}" ${o.id === value ? 'selected' : ''}>${esc(o.name)}</option>`,
      )
      .join('')
  );
}
export async function api(route, body, method, binary = false) {
  const resp = await fetch('/api/' + route, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (!resp.ok) {
    let reason;
    try {
      reason = (await resp.json()).error;
    } catch {}
    const err = new Error(reason || 'Сервер вернул ошибку ' + resp.status);
    err.status = resp.status;
    throw err;
  }
  return binary ? resp.blob() : resp.json();
}
export function download(content, name, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
