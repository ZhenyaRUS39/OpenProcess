import { api, esc, icon, options } from './ui.js';

const operations = new Map([
  ['source', 'Исходное число'],
  ['records', 'Исходный реестр'],
  ['sum', 'Сложение'],
  ['subtract', 'Вычитание'],
  ['multiply', 'Умножение'],
  ['divide', 'Деление'],
  ['shortfall', 'Разность, минимум ноль'],
  ['filter', 'Сумма от порога'],
  ['duplicates', 'Только повторные строки'],
  ['dedup', 'Проверка дублей'],
  ['join', 'Отбор по ключам второго реестра'],
  ['merge', 'Объединение строк'],
  ['group', 'Группировка по ключу'],
  ['manual', 'Ручное решение'],
]);
const numeric = new Set(['sum', 'subtract', 'multiply', 'divide', 'shortfall']);
const fixed = { subtract: 2, divide: 2, shortfall: 2, filter: 1, duplicates: 1, group: 1, join: 2 };
const symbols = { sum: ' + ', subtract: ' − ', multiply: ' × ', divide: ' ÷ ', shortfall: ' − ' };
export const fmt = (value) =>
  Number.isFinite(value) ? value.toLocaleString('ru-RU', { maximumFractionDigits: 9 }) : '—';
const parse = (input) => {
  const s = String(input)
    .trim()
    .replace(/[\u00a0\u202f ]/g, '')
    .replace(',', '.');
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null;
};
const list = (v) => (Array.isArray(v) ? v : []);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const choices = (arr) => arr.map(([id, name]) => ({ id, name }));
const field = (label, body) => `<label class="field">${esc(label)}${body}</label>`;
const input = (id, value, attrs = '') =>
  `<input id="${id}" inputmode="decimal" value="${esc(value)}" ${attrs}>`;
const rowText = (rows) =>
  list(rows)
    .map((row) =>
      [row?.key, row?.value, row?.source, row?.included === false ? row.reason : '']
        .join('\t')
        .trimEnd(),
    )
    .join('\n');
const readRows = (source) =>
  source
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const [key, value, source, ...rest] = line
        .split(line.includes('\t') ? '\t' : ';')
        .map((v) => v.trim());
      const reason = rest.join(' ');
      return {
        key,
        value: parse(value),
        source: source || '',
        ...(reason ? { included: false, reason } : {}),
      };
    });
function eligible(node, id) {
  return node.outputs.includes(id) || list(node.externalInputs).some((r) => r.dataId === id);
}
function inputsFor(node, id) {
  if (!node || list(node.constants).includes(id)) return [];
  return node.inputs.filter(
    (input) => !node.rules || node.rules.some((r) => r.input === input && r.output === id),
  );
}
export function describe(rule, name) {
  if (!rule) return 'Не задано';
  if (rule.op === 'source') return fmt(rule.value);
  if (rule.op === 'records') return 'Строк в реестре · ' + list(rule.rows).length;
  const args = list(rule.args).map((arg) => (typeof arg === 'string' ? name(arg) : fmt(arg)));
  if (numeric.has(rule.op)) {
    const expr = args.join(symbols[rule.op]);
    return rule.op === 'shortfall' ? `макс(${expr}, 0)` : expr;
  }
  const mode =
    rule.op === 'dedup'
      ? rule.deduplicate === false
        ? 'Учесть повтор'
        : 'Снять повтор'
      : rule.op === 'filter'
        ? `Сумма ≥ ${fmt(rule.threshold)}`
        : rule.op === 'group' && rule.groupParts
          ? `Группировка · частей ключа ${rule.groupParts}`
          : operations.get(rule.op) || 'Неизвестное правило';
  return [mode, ...args].join(' · ');
}
function recordsView(rows) {
  if (!Array.isArray(rows)) return '';
  const count = rows.filter((row) => row.included).length;
  return `<details class="sc-records" open><summary>В расчёте ${count} из ${rows.length} строк</summary>
    <div class="sc-scroll"><table><thead><tr><th>Ключ и источник</th><th>Сумма</th><th>Участие</th></tr></thead><tbody>
    ${rows
      .map(
        (row) => `<tr class="${row.included ? '' : 'sc-excluded'}"><td>${esc(row.key)}
        <small>${esc(row.source || (row.lines ? 'Строки ' + row.lines.join(', ') : 'Строка ' + row.line))}</small></td>
        <td>${fmt(row.value)}</td><td>${row.included ? 'Учтена' : 'Исключена'}<small>${esc(row.reason)}</small></td></tr>`,
      )
      .join('')}
    </tbody></table></div></details>`;
}

export function openScenario(ctx) {
  const { project } = ctx;
  const datasets = new Map(project.datasets.map((d) => [d.id, d]));
  if (!datasets.size) {
    ctx.toast('Сначала добавьте данные в каталог.');
    return;
  }
  const nodes = project.processes.flatMap((p) => p.nodes);
  const name = (id) => datasets.get(id)?.name || id;
  const draft = new Map();
  const rule = (id) => (draft.has(id) ? draft.get(id) : datasets.get(id)?.calc);
  const history = list(project.scenarioHistory).filter((h) => h && Array.isArray(h.changes));
  const dedup = project.datasets.find((d) => d.calc?.op === 'dedup');
  const selected = nodes.find((n) => n.id === ctx.nodeId);
  const preferred =
    datasets.get(ctx.dataId) ||
    datasets.get(selected?.outputs[0] || selected?.inputs[0]) ||
    dedup ||
    project.datasets.find((d) => d.calc?.op === 'source') ||
    project.datasets[0];
  let editing = preferred.id,
    focus = editing,
    all = false,
    report = [],
    pending = false;
  let generation = 0,
    timer,
    playing,
    restored = null;
  const dialog = document.createElement('dialog');
  dialog.id = 'scenario';
  dialog.setAttribute('aria-labelledby', 'scenarioTitle');
  const $ = (selector) => dialog.querySelector(selector);
  const quick = dedup
    ? `<button type="button" class="btn small" id="scenarioDuplicate">${icon('table', 15)} Проверить повтор</button>`
    : '';
  dialog.innerHTML = `<header class="dialog-head">
    <div><h2 id="scenarioTitle">Что изменится</h2><small>Черновик · версия ${esc(ctx.revision)} · ${esc(project.name)}</small></div>
    <div class="sc-actions">${quick}
      <button type="button" class="btn small" id="scenarioHistory" aria-expanded="false">История (${history.length})</button>
      <button type="button" class="iconbtn" aria-label="Закрыть" data-close>${icon('x')}</button>
    </div></header>
    <div id="scHistory" hidden></div>
    <div id="scWork">
      <aside>
        ${field('Изменить данные', `<select id="scenarioData">${options(project.datasets, editing)}</select>`)}
        <div id="scRule"></div>
        <button type="button" id="scReset" class="btn small">${icon('undo', 14)} Сбросить черновик</button>
      </aside>
      <section aria-label="Сравнение расчётов">
        <div class="sc-actions sc-top">
          <strong id="scSummary" aria-live="polite"></strong>
          <label><input type="checkbox" id="scAll"> Показать все</label>
        </div>
        <div id="scCompare"></div>
        <div id="scDetail"></div>
      </section>
    </div>
    <div id="scWarning" role="alert" hidden></div>
    <footer>
      ${field('Автор', `<input id="scenarioAuthor" maxlength="100" autocomplete="off" placeholder="Имя или роль" required>`)}
      ${field('Основание изменения', `<input id="scenarioReason" maxlength="500" placeholder="Почему нужно применить изменения" required>`)}
      <div class="sc-actions">
        <button type="button" class="btn" data-close>Отменить</button>
        <button type="button" class="btn primary" id="scenarioApply" disabled>${icon('check', 16)} Применить</button>
      </div>
    </footer>`;
  document.body.append(dialog);
  function warn(text = '') {
    $('#scWarning').hidden = !text;
    $('#scWarning').textContent = text;
  }
  function setDraft(id, next) {
    if (equal(next ?? null, datasets.get(id)?.calc ?? null)) draft.delete(id);
    else draft.set(id, next);
  }
  function chooseNode(id) {
    const candidates = nodes.filter((n) => eligible(n, id));
    const owner = rule(id)?.nodeId;
    return (
      candidates.find((n) => n.id === owner) ||
      candidates.find((n) => n.id === ctx.nodeId) ||
      candidates.find((n) => !n.inputs.includes(id)) ||
      candidates[0]
    );
  }
  function renderEditor() {
    $('#scenarioData').value = editing;
    const calc = rule(editing),
      node = chooseNode(editing);
    const choicesForData = nodes.filter((n) => eligible(n, editing));
    const op = calc?.op || '';
    const args = list(calc?.args);
    const refs = list(calc?.refs);
    const available = inputsFor(node, editing);
    const isSource =
      node &&
      (!node.inputs.length ||
        list(node.constants).includes(editing) ||
        list(node.externalInputs).some((r) => r.dataId === editing));
    const enabled = [...operations].filter(
      ([key]) => key === 'manual' || isSource === ['source', 'records'].includes(key) || key === op,
    );
    const unit = datasets.get(editing).unit;
    const prefix = `<p class="sc-hint">${esc(node?.name || 'Нет источника')}${unit ? ' · ' + esc(unit) : ''}</p>`;
    if (!node) {
      $('#scRule').innerHTML =
        prefix + '<p>Добавьте набор на выход блока или укажите внешний источник на входе.</p>';
      return;
    }
    let fields = '';
    if (op === 'source') {
      fields =
        field('Новое значение', input('scenarioValue', calc.value)) +
        `<small>До изменения · ${fmt(datasets.get(editing).calc?.value)}</small>`;
    } else if (op === 'records') {
      fields =
        field(
          'Записи',
          `<textarea id="scRows" rows="6" spellcheck="false" wrap="off">${esc(rowText(calc.rows))}</textarea>`,
        ) +
        '<small>Вставьте из таблицы ключ и число. Дальше можно указать источник и причину исключения. Разделитель — табуляция или точка с запятой. Причина исключает строку.</small>';
    } else if (op === 'manual') {
      fields = '<p class="sc-hint">На этом шаге расчёт остановится до решения специалиста.</p>';
    } else if (op) {
      const variable = !Object.hasOwn(fixed, op);
      if (op === 'dedup')
        fields = `<div class="sc-modes" role="group" aria-label="Повторная строка">
        <button type="button" data-dedup="false" aria-pressed="${calc.deduplicate === false}">Учесть повтор</button>
        <button type="button" data-dedup="true" aria-pressed="${calc.deduplicate !== false}">Снять повтор</button>
      </div>`;
      if (op === 'filter') fields += field('Минимальная сумма', input('scThreshold', calc.threshold));
      if (op === 'join')
        fields += `<label class="sc-hint"><input id="scVerify" type="checkbox" ${calc.verifyAmount ? 'checked' : ''}> Остановиться, если ключ или сумма не подтверждены</label>`;
      if (op === 'group')
        fields += field(
          'Частей ключа до «/» · 0 для всего ключа',
          input('scParts', calc.groupParts ?? 0),
        );
      fields += args
        .map((arg, i) => {
          const literal = typeof arg === 'number' || arg === null;
          const opts = available.map((id) => ({ id: 'd:' + id, name: name(id) }));
          if (numeric.has(op)) opts.push({ id: 'literal', name: 'Число' });
          return `<div class="sc-arg">
          <select aria-label="Аргумент ${i + 1}" data-arg="${i}">${options(opts, literal ? 'literal' : 'd:' + arg, 'Выберите вход')}</select>
          ${literal ? input('scNumber' + i, arg, `data-number="${i}" aria-label="Число ${i + 1}"`) : ''}
          ${variable ? `<button type="button" class="iconbtn" aria-label="Убрать аргумент ${i + 1}" data-remove="${i}">${icon('x', 15)}</button>` : ''}
        </div>`;
        })
        .join('');
      if (variable && args.length < (op === 'dedup' ? 2 : 128))
        fields += '<button class="btn small" type="button" id="scAdd">+ Аргумент</button>';
      const unused = available.filter((id) => !args.includes(id));
      if (unused.length)
        fields += `<div class="sc-refs"><strong>Использовать для справки</strong>
        ${unused.map((id) => `<label><input type="checkbox" data-ref="${esc(id)}" ${refs.includes(id) ? 'checked' : ''}> ${esc(name(id))}</label>`).join('')}
        <small>Проверяется наличие данных. Значение в формулу не подставляется.</small></div>`;
    } else {
      fields =
        '<small>Описание блока не выполняется. Выберите операцию, чтобы посчитать результат.</small>';
    }
    $('#scRule').innerHTML =
      (choicesForData.length > 1
        ? field('Источник правила', `<select id="scNode">${options(choicesForData, node.id)}</select>`)
        : prefix) +
      field('Операция', `<select id="scOp">${options(choices(enabled), op, 'Нет правила')}</select>`) +
      fields +
      (calc
        ? `<details class="sc-note"><summary>Пояснение к правилу</summary><textarea id="scNote" aria-label="Пояснение" maxlength="600">${esc(calc.note)}</textarea></details>`
        : '');
  }
  function fresh(op, node) {
    if (!op) return null;
    const next = { nodeId: node.id, op };
    if (op === 'source') next.value = null;
    else if (op === 'records') next.rows = [];
    else if (op !== 'manual') {
      next.args = inputsFor(node, editing).slice(0, fixed[op] || (op === 'dedup' ? 2 : 128));
      while (next.args.length < (fixed[op] || (op === 'multiply' ? 2 : 1)))
        next.args.push(numeric.has(op) ? null : '');
      if (op === 'dedup') next.deduplicate = true;
      if (op === 'group') next.groupParts = 0;
      if (op === 'filter') next.threshold = 0;
    }
    return next;
  }
  function visible() {
    if (all) return report;
    const filtered = report.filter(
      (s) =>
        s.dataId === editing ||
        (draft.size ? s.affected : !['source', 'records', 'join', 'merge', 'duplicates'].includes(s.op)),
    );
    return filtered.length ? filtered : report;
  }
  function draw() {
    const rows = visible();
    if (!rows.some((s) => s.dataId === focus)) focus = editing;
    const affected = report.filter((s) => s.affected);
    const changed = affected.filter((s) => s.changed && !s.error);
    const stopped = (draft.size ? affected : report).filter((s) => s.error);
    const headline = draft.size
      ? `Изменилось · ${changed.length}   Без изменения · ${affected.length - changed.length - stopped.length}`
      : 'Исходный расчёт';
    $('#scSummary').textContent = headline + (stopped.length ? '   Остановки · ' + stopped.length : '');
    const previousScroll = $('#scCompare .sc-scroll')?.scrollTop || 0;
    $('#scCompare').innerHTML = `<div class="sc-scroll"><table>
      <thead><tr><th>Результат</th><th>Было</th><th>Станет</th><th>Разница</th></tr></thead>
      <tbody>${rows
        .map((s) => {
          const id = s.dataId,
            unit = datasets.get(id)?.unit;
          const delta = s.error
            ? 'Остановка'
            : s.before === null
              ? 'Новое'
              : s.delta === 0
                ? s.changed
                  ? 'Строки'
                  : s.affected
                    ? 'Без изменения'
                    : '—'
                : (s.delta > 0 ? '+' : '') + fmt(s.delta);
          return `<tr class="${s.changed || s.error ? 'sc-diff' : ''} ${s.dataId === focus ? 'sc-chosen' : ''}">
          <td><button type="button" data-result="${esc(id)}" aria-pressed="${focus === id}">${esc(name(id))}${unit ? ' <small>' + esc(unit) + '</small>' : ''}</button></td>
          <td>${fmt(s.before)}</td><td><strong>${fmt(s.after)}</strong></td><td>${delta}</td></tr>`;
        })
        .join('')}</tbody></table></div>`;
    const result = rows.find((s) => s.dataId === focus);
    const calc = rule(focus);
    const scroll = $('#scCompare .sc-scroll');
    scroll.scrollTop = previousScroll;
    const chosen = $('.sc-chosen');
    if (chosen && scroll.clientHeight) {
      const table = scroll.getBoundingClientRect(),
        active = chosen.getBoundingClientRect();
      const min = table.top + scroll.querySelector('thead').offsetHeight;
      if (active.top < min) scroll.scrollTop += active.top - min;
      else if (active.bottom > table.bottom) scroll.scrollTop += active.bottom - table.bottom;
    }
    const node = chooseNode(focus);
    const byId = new Map(report.map((s) => [s.dataId, s]));
    const expression = (key) =>
      describe(key === 'before' ? datasets.get(focus)?.calc : calc, (id) => fmt(byId.get(id)?.[key])) +
      ' = ' +
      fmt(result?.[key]);
    const previous = byId.get(focus)?.before;
    const process = project.processes.find((p) => p.nodes.includes(node));
    const refs = list(calc?.refs);
    $('#scDetail').innerHTML = `<div class="sc-actions"><strong>${esc(name(focus))}</strong>
      <button type="button" class="iconbtn" id="scPrev" aria-label="Предыдущий шаг">${icon('undo', 15)}</button>
      <button type="button" class="btn small" id="scPlay">${playing ? 'Пауза' : 'По шагам'}</button>
      <button type="button" class="iconbtn" id="scNext" aria-label="Следующий шаг">${icon('redo', 15)}</button>
      ${editing !== focus ? '<button type="button" class="btn small" id="scEdit">К правилу</button>' : ''}</div>
      <small>${esc([process?.name, node?.name].filter(Boolean).join(' · '))}</small>
      ${result?.error ? `<p class="sc-error">${esc(result.error)}</p>` : ''}
      <p>${esc(describe(calc, name))}</p>
      ${
        numeric.has(calc?.op) && !result?.error
          ? `<div class="sc-equation">
        ${result?.affected && previous !== null ? `<small>Было · ${esc(expression('before'))}</small>` : ''}
        <b>${esc(expression('after'))}</b></div>`
          : ''
      }
      ${refs.length ? `<small>Для справки · ${esc(refs.map(name).join(', '))}</small>` : ''}
      ${calc?.note ? `<p class="sc-hint">${esc(calc.note)}</p>` : ''}
      ${recordsView(result?.rows)}
      ${result?.beforeRows ? `<details class="sc-note"><summary>Строки до изменения</summary>${recordsView(result.beforeRows)}</details>` : ''}
      <div class="sc-inputs">${list(calc?.args)
        .filter((id) => typeof id === 'string' && byId.has(id))
        .map(
          (id) =>
            `<button type="button" class="btn small" data-input="${esc(id)}">${esc(name(id))} · ${fmt(byId.get(id)?.after)}</button>`,
        )
        .join('')}</div>`;
  }
  function stop() {
    clearInterval(playing);
    playing = null;
    if ($('#scPlay')) $('#scPlay').textContent = 'По шагам';
  }
  function step(dir) {
    const rows = visible();
    if (!rows.length) return;
    const i = rows.findIndex((s) => s.dataId === focus);
    const next = (i + dir + rows.length) % rows.length;
    if (next === rows.length - 1) stop();
    focus = rows[next].dataId;
    draw();
  }
  function refresh(wait = 0) {
    stop();
    warn();
    const token = ++generation;
    clearTimeout(timer);
    pending = true;
    $('#scReset').disabled = !draft.size;
    $('#scenarioApply').disabled = true;
    $('#scSummary').textContent = 'Пересчёт…';
    $('#scWork section').setAttribute('aria-busy', 'true');
    timer = setTimeout(async () => {
      try {
        const overrides = Array.from(draft, ([dataId, calc]) => ({ dataId, calc }));
        const response = await api('scenario', { project, overrides });
        if (token !== generation || !dialog.open) return;
        report = response.steps;
        draw();
        const invalid = report.find(
          (s) => s.error && draft.has(s.dataId) && rule(s.dataId) && s.op !== 'manual',
        );
        const broken = report.filter((s) => s.error && !s.beforeError && s.affected);
        if (invalid) warn(name(invalid.dataId) + ' · ' + invalid.error);
        else if (broken.length)
          warn(
            'Расчёт остановится для следующих данных — ' + broken.map((s) => name(s.dataId)).join(', '),
          );
        pending = false;
        $('#scenarioApply').disabled = !draft.size || !!invalid;
      } catch (error) {
        if (token !== generation) return;
        warn(error.message);
        report = [];
        $('#scSummary').textContent = 'Пересчёт недоступен';
        $('#scCompare').replaceChildren();
        $('#scDetail').replaceChildren();
      } finally {
        if (token === generation) $('#scWork section').removeAttribute('aria-busy');
      }
    }, wait);
  }
  function edit(id) {
    if (!datasets.has(id)) return;
    stop();
    editing = focus = id;
    renderEditor();
    if (!pending) draw();
    $('#scWork aside').scrollTop = 0;
  }
  function update(next, live = false) {
    focus = editing;
    restored = null;
    setDraft(editing, next);
    if (!live) renderEditor();
    refresh(live ? 180 : 0);
  }
  function toggleHistory(show) {
    stop();
    $('#scHistory').hidden = !show;
    $('#scWork').hidden = show;
    $('footer').hidden = show;
    $('#scenarioHistory').setAttribute('aria-expanded', String(show));
    $('#scenarioHistory').textContent = show ? 'К черновику' : `История (${history.length})`;
    if (!show) return;
    $('#scHistory').innerHTML = history.length
      ? history
          .map(
            (entry, i) => `<article>
      <div class="sc-actions"><strong>${esc(entry.author)}</strong><small>${esc(new Date(entry.at).toLocaleString('ru-RU'))} · из версии ${esc(entry.baseRevision)}</small></div>
      <p>${esc(entry.reason)}</p>
      ${entry.changes.map((c) => `<p><b>${esc(name(c?.dataId))}</b> · ${esc(describe(c?.before, name))} → ${esc(describe(c?.after, name))}</p>`).join('')}
      <small>${list(entry.results)
        .map((s) => esc(name(s?.dataId)) + ' ' + fmt(s?.before) + ' → ' + fmt(s?.after))
        .join(' · ')}</small>
      ${
        entry.changes.length &&
        entry.changes.every(
          (c) =>
            c && datasets.has(c.dataId) && equal(datasets.get(c.dataId).calc ?? null, c.after ?? null),
        )
          ? `<button type="button" class="btn small" data-restore="${i}">Вернуть прежние правила в черновик</button>`
          : '<small>Для части данных правила уже изменились.</small>'
      }
    </article>`,
          )
          .reverse()
          .join('')
      : '<p>Пока нет применённых изменений.</p>';
  }
  function apply() {
    if (pending || !draft.size || $('#scenarioApply').disabled) return;
    if (ctx.isCurrent && !ctx.isCurrent()) {
      warn('Модель изменилась. Откройте расчёт заново.');
      return;
    }
    const author = $('#scenarioAuthor').value.trim(),
      reason = $('#scenarioReason').value.trim();
    if (!author || !reason) {
      warn('Укажите автора и основание изменения.');
      $(author ? '#scenarioReason' : '#scenarioAuthor').focus();
      return;
    }
    const changes = Array.from(draft, ([dataId, after]) => ({
      dataId,
      before: datasets.get(dataId).calc ?? null,
      after,
    }));
    const entry = {
      author,
      reason,
      baseRevision: ctx.revision,
      at: new Date().toISOString(),
      changes,
      results: report
        .filter((s) => s.affected)
        .map(({ dataId, before, after, error }) => ({ dataId, before, after, error })),
    };
    if (restored) entry.restores = restored;
    const next = {
      ...project,
      scenarioHistory: [...history, entry],
      datasets: project.datasets.map((d) => {
        if (!draft.has(d.id)) return d;
        const item = { ...d };
        if (rule(d.id)) item.calc = rule(d.id);
        else delete item.calc;
        return item;
      }),
    };
    if (new Blob([JSON.stringify({ project: next, revision: ctx.revision })]).size > 4 * 1024 * 1024) {
      warn('С историей проект больше 4 МиБ. Уменьшите объём изменений.');
      return;
    }
    ctx.change(() => {
      project.datasets = next.datasets;
      project.scenarioHistory = next.scenarioHistory;
    });
    dialog.close();
    ctx.toast('Изменения применены. История расчётов доступна в окне «Что изменится».');
  }
  dialog.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.closest('#scRule') || el.matches('select,[type=checkbox]')) return;
    const calc = { ...rule(editing) };
    if (el.id === 'scenarioValue') calc.value = parse(el.value);
    else if (el.id === 'scRows') calc.rows = readRows(el.value);
    else if (el.id === 'scThreshold') calc.threshold = parse(el.value);
    else if (el.id === 'scParts') calc.groupParts = parse(el.value);
    else if (el.id === 'scNote') calc.note = el.value;
    else if (el.hasAttribute('data-number')) {
      calc.args = [...calc.args];
      calc.args[Number(el.dataset.number)] = parse(el.value);
    } else return;
    update(calc, true);
  });
  dialog.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'scenarioData') return edit(el.value);
    if (el.id === 'scVerify') return update({ ...rule(editing), verifyAmount: el.checked });
    if (el.id === 'scAll') {
      all = el.checked;
      if (!pending) draw();
      return;
    }
    if (el.id === 'scNode')
      return update(
        fresh(
          'manual',
          nodes.find((n) => n.id === el.value),
        ),
      );
    if (el.id === 'scOp') return update(fresh(el.value, chooseNode(editing)));
    const calc = { ...rule(editing) };
    if (el.hasAttribute('data-arg')) {
      calc.args = [...calc.args];
      calc.args[Number(el.dataset.arg)] = el.value === 'literal' ? null : el.value.slice(2);
      if (calc.refs) calc.refs = calc.refs.filter((id) => !calc.args.includes(id));
    } else if (el.hasAttribute('data-ref')) {
      calc.refs = Array.from(dialog.querySelectorAll('[data-ref]:checked'), (e) => e.dataset.ref);
    } else return;
    update(calc);
  });
  dialog.addEventListener('click', (e) => {
    e.stopPropagation();
    const button = e.target.closest('button');
    if (!button || button.disabled) return;
    const wasPlaying = !!playing;
    stop();
    const data = button.dataset;
    if ('close' in data) return dialog.close();
    if ('dedup' in data) return update({ ...rule(editing), deduplicate: data.dedup === 'true' });
    if ('result' in data) {
      focus = data.result;
      draw();
      return;
    }
    if ('input' in data) {
      focus = data.input;
      if (!visible().some((s) => s.dataId === focus)) all = $('#scAll').checked = true;
      draw();
      return;
    }
    if ('remove' in data)
      return update({
        ...rule(editing),
        args: rule(editing).args.filter((_, i) => i !== Number(data.remove)),
      });
    if ('restore' in data) {
      const entry = history[Number(data.restore)];
      for (const c of entry.changes) setDraft(c.dataId, c.before ?? null);
      restored = entry.at;
      $('#scenarioReason').value = 'Возврат к правилам версии ' + entry.baseRevision;
      toggleHistory(false);
      edit(entry.changes[0].dataId);
      refresh();
      return;
    }
    switch (button.id) {
      case 'scenarioApply':
        return apply();
      case 'scenarioHistory':
        return toggleHistory($('#scHistory').hidden);
      case 'scenarioDuplicate':
        toggleHistory(false);
        return edit(dedup.id);
      case 'scEdit':
        return edit(focus);
      case 'scNext':
        return step(1);
      case 'scPrev':
        return step(-1);
      case 'scPlay':
        if (wasPlaying) return;
        playing = setInterval(() => step(1), 2600);
        step(1);
        return;
      case 'scReset':
        draft.clear();
        restored = null;
        $('#scenarioReason').value = '';
        renderEditor();
        refresh();
        return;
      case 'scAdd': {
        const calc = rule(editing);
        const id = inputsFor(chooseNode(editing), editing).find((id) => !calc.args.includes(id));
        return update({
          ...calc,
          args: [...calc.args, id ?? (numeric.has(calc.op) ? null : '')],
          refs: list(calc.refs).filter((v) => v !== id),
        });
      }
    }
  });
  dialog.addEventListener('keydown', (e) => e.stopPropagation());
  dialog.addEventListener(
    'close',
    () => {
      generation++;
      clearTimeout(timer);
      stop();
      dialog.remove();
    },
    { once: true },
  );
  renderEditor();
  dialog.showModal();
  refresh();
}
