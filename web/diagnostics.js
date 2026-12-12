import { esc, icon, chip, plural } from './ui.js';
import { newEdge, uid } from './seed.js';

const titles = {
  missingInput: 'Вход без поставщика',
  missingRule: 'Выход без правила',
  missingSource: 'Не указан источник',
  incompleteSource: 'Неполная ссылка на источник',
  ambiguousSource: 'Несколько источников',
  unusedOutput: 'Выход без получателя',
  implicitRule: 'Все входы по умолчанию',
  looseEdge: 'Свободный конец стрелки',
  emptyEdge: 'Не задано назначение связи',
  cycle: 'Цикл данных',
  condition: 'Условный переход',
  controlOnly: 'Только порядок выполнения',
};

const action = (key, label, style = '', glyph = '') =>
  `<button type="button" class="btn small ${style}" data-diag="${key}">${glyph && icon(glyph, 15)}${esc(label)}</button>`;
const category = (issue) => (issue.confirmed ? 'confirmed' : issue.level);

// Разрешаем подключить только уже объявленный выход. Управляющие стрелки
// сохраняют своё назначение, даже если те же блоки можно соединить данными.
function candidates(project, target, node, data) {
  const choices = [];
  for (const source of project.processes) {
    const cross = source !== target;
    if (cross && node.kind !== 'input') continue;
    for (const from of source.nodes) {
      if (from === node || !from.outputs.includes(data) || (cross && from.kind !== 'output'))
        continue;
      const routes = cross
        ? project.links.filter((l) => l.fromNode === from.id && l.toNode === node.id)
        : source.edges.filter(
            (e) =>
              e.from === from.id &&
              e.to === node.id &&
              !(e.controlOnly ?? ('sourceId' in e && 'bpmnElement' in from && !e.data.length)),
          );
      for (const route of routes.length ? routes : [null]) {
        const suffix = route
          ? route.condition || route.name || (routes.length > 1 ? route.id : '')
          : '';
        const name = (cross ? source.name + ' / ' : '') + from.name;
        choices.push({
          label:
            (route ? 'Восстановить' : 'Соединить') + ' · ' + name + (suffix ? ' · ' + suffix : ''),
          route,
          apply() {
            if (route) route.data.push(data);
            else if (cross)
              project.links.push({
                id: uid('link'),
                fromProcess: source.id,
                fromNode: from.id,
                toProcess: target.id,
                toNode: node.id,
                data: [data],
              });
            else source.edges.push(newEdge(from.id, node.id, [data]));
          },
        });
      }
    }
  }
  return choices.sort((a, b) => Number(!a.route) - Number(!b.route));
}

export function openDiagnostics(ctx) {
  const { project, issues, totals } = ctx;
  const processes = new Map(project.processes.map((p) => [p.id, p]));
  const nodes = new Map(project.processes.flatMap((p) => p.nodes.map((n) => [n.id, n])));
  const data = new Map(project.datasets.map((d) => [d.id, d]));
  const focus = issues.find((i) => i.id === ctx.focusId);
  const filters = {
    active: 'Все замечания',
    error: 'Разрывы',
    warning: 'Проверить',
    info: 'Переходы',
    confirmed: 'Исключения',
  };
  const matches = (i, key) =>
    key === 'active' ? !i.confirmed && i.level !== 'info' : category(i) === key;
  const dlg = document.createElement('dialog');
  dlg.className = 'op-diagnostics';
  dlg.setAttribute('aria-labelledby', 'opCheckTitle');
  dlg.innerHTML = `<div class="dialog-head"><div><span class="eyebrow">Весь проект · ${plural(processes.size, ['процесс', 'процесса', 'процессов'])}</span>
    <h2 id="opCheckTitle">Проверить схему</h2>
    ${
      totals
        ? `<p class="diag-summary">Явные зависимости выходов <b>${totals.explicit}</b>
      · По умолчанию <b>${totals.implicit}</b> · Константы <b>${totals.constant}</b>
      · Внешние входы <b>${totals.external}</b></p>`
        : ''
    }</div>
    <button type="button" class="iconbtn" data-diag="close" aria-label="Закрыть">${icon('x')}</button></div>
    <div class="diag-filters">${Object.entries(filters)
      .map(
        ([key, label]) =>
          `<button type="button" data-filter="${key}">${label} <b>${issues.filter((i) => matches(i, key)).length}</b></button>`,
      )
      .join('')}</div>
    <div class="diag-body"><p class="diag-hint"></p><div class="diag-list"></div></div>`;

  function record(issue, index) {
    const { processId, nodeId, dataId, kind, edgeId, affected, affectedNodeIds } = issue;
    const proc = processes.get(processId);
    const edge = edgeId && (issue.link ? project.links : proc.edges).find((e) => e.id === edgeId);
    const path = edge
      ? [nodes.get(edge.fromNode ?? edge.from)?.name, nodes.get(edge.toNode ?? edge.to)?.name]
          .map((s) => s || 'Свободный конец')
          .join(' → ')
      : nodes.get(nodeId)?.name;
    const downstream = affected
      .map(
        (item, i) =>
          `<button type="button" data-diag="result" data-index="${i}" title="${esc(processes.get(item.processId)?.name)}">${icon('arrow', 14)}
        ${esc(nodes.get(item.nodeId)?.name)} · ${esc(data.get(item.dataId)?.name)}</button>`,
      )
      .join('');
    const summary = affectedNodeIds.length
      ? plural(affectedNodeIds.length, ['зависимый блок', 'зависимых блока', 'зависимых блоков'])
      : '';
    return `<article data-issue="${index}" data-level="${category(issue)}">
      <p class="diag-path">${esc(proc.name)} / <strong>${esc(path)}</strong></p>
      <h3>${esc(titles[kind] || kind)} ${dataId ? chip(data.get(dataId)) : ''}</h3>
      <p>${esc(issue.message)}</p>
      ${
        summary || downstream
          ? `<div class="diag-impact">${summary ? esc(summary) + (downstream ? ' · ' : '') : ''}
        ${downstream ? 'Затронутые результаты' : ''}${
          affected.length > 3
            ? `<details><summary>Показать все (${affected.length})</summary>${downstream}</details>`
            : downstream
        }</div>`
          : ''
      }
      ${issue.confirmed ? `<p class="diag-exception"><b>Основание исключения</b> · ${esc(issue.reason)}</p>` : ''}
      <div class="diag-actions">
        ${nodeId ? action('visit', 'Показать причину', '', 'fit') : ''}
        ${action('fix', issue.level === 'info' ? 'Свойства связи' : 'Исправить', 'primary', 'edit')}
        ${
          issue.confirmed
            ? action('undo', 'Снять подтверждение', 'flat', 'undo')
            : issue.level === 'info'
              ? ''
              : action('except', 'Подтвердить исключение', 'flat')
        }
      </div><div class="diag-editor" hidden></div></article>`;
  }

  function render(key) {
    for (const b of dlg.querySelectorAll('[data-filter]'))
      b.setAttribute('aria-pressed', String(b.dataset.filter === key));
    dlg.querySelector('.diag-hint').textContent =
      {
        info:
          (totals
            ? `Только порядок выполнения · ${totals.controlOnly}. Условные переходы · ${totals.conditional}. `
            : '') + 'В модели видны возможные переходы. Факт выполнения не проверяется.',
        confirmed:
          'Исключения хранятся в проекте. Снимите подтверждение, чтобы вернуть замечание в проверку.',
      }[key] ||
      'Фильтры на схеме не влияют на проверку. Одна причина может затрагивать несколько результатов.';
    const rows = issues.map((issue, i) => (matches(issue, key) ? record(issue, i) : '')).join('');
    dlg.querySelector('.diag-list').innerHTML =
      rows ||
      `<div class="diag-empty">${icon('check', 22)}
      ${key === 'active' ? 'Открытых замечаний нет' : 'В этой группе ничего нет'}</div>`;
    dlg.querySelector('.diag-body').scrollTop = 0;
  }

  function save(edit, note) {
    ctx.change(edit);
    dlg.close();
    ctx.toast(note);
  }

  function exception(issue, reason) {
    save(
      () => {
        const rest = Array.isArray(project.diagnosticExceptions)
          ? project.diagnosticExceptions.filter((x) => x?.id !== issue.id)
          : [];
        if (reason) rest.push({ id: issue.id, reason });
        if (rest.length) project.diagnosticExceptions = rest;
        else delete project.diagnosticExceptions;
      },
      reason ? 'Исключение подтверждено' : 'Подтверждение снято',
    );
  }

  function promptText(editor, label, submit, apply) {
    editor.hidden = false;
    editor.innerHTML = `<form><label class="field">${label}
      <input name="answer" maxlength="300" required pattern=".*\\S.*" title="Введите текст"></label>
      <div class="diag-actions"><button class="btn small primary" type="submit">${submit}</button>
        ${action('cancel', 'Отмена')}</div></form>`;
    const form = editor.querySelector('form');
    form.onsubmit = (event) => {
      event.preventDefault();
      apply(form.elements.answer.value.trim());
    };
    form.elements.answer.focus();
  }

  function edit(issue) {
    dlg.close();
    if (issue.link && ctx.editLink) ctx.editLink(issue.edgeId);
    else if (issue.edgeId && ctx.editEdge) ctx.editEdge(issue.processId, issue.edgeId);
    else if (issue.kind === 'incompleteSource' && ctx.editDataset) ctx.editDataset(issue.dataId);
    else ctx.edit(issue.processId, issue.nodeId);
  }

  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  dlg.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.filter) return render(b.dataset.filter);
    const cmd = b.dataset.diag;
    if (cmd === 'close') return dlg.close();
    const row = b.closest('[data-issue]');
    if (!row || !cmd) return;
    const editor = row.querySelector('.diag-editor');
    const issue = issues[Number(row.dataset.issue)];
    const { processId, nodeId, dataId, kind } = issue;
    const node = nodes.get(nodeId);
    const proc = processes.get(processId);
    if (cmd === 'visit' || cmd === 'result') {
      const target = cmd === 'visit' ? issue : issue.affected[Number(b.dataset.index)];
      dlg.close();
      ctx.visit(target.processId, target.nodeId);
    } else if (cmd === 'undo') exception(issue);
    else if (cmd === 'except')
      promptText(editor, 'Почему это допустимо в проекте?', 'Подтвердить', (reason) =>
        exception(issue, reason),
      );
    else if (cmd === 'cancel') editor.hidden = true;
    else if (cmd === 'external')
      promptText(editor, 'Поставщик данных или система', 'Указать внешний ввод', (supplier) =>
        save(() => {
          node.externalInputs = [
            ...(node.externalInputs || []).filter((x) => x.dataId !== dataId),
            { dataId, supplier },
          ];
        }, 'Указан внешний поставщик'),
      );
    else if (cmd === 'fix' && kind === 'missingInput') {
      const choices = candidates(project, proc, node, dataId);
      editor.hidden = false;
      editor.innerHTML = `<strong>Укажите источник · ${esc(data.get(dataId).name)}</strong>
        <div class="diag-actions">${choices.map((c, i) => action('connect-' + i, c.label, '', 'connect')).join('')}
          ${action('external', 'Внешний ввод', '', 'external') + action('edit', 'Свойства блока')}</div>`;
      editor.querySelector('button').focus();
    } else if (cmd === 'fix' && kind === 'ambiguousSource') {
      const supplier = node.externalInputs?.find((input) => input.dataId === dataId)?.supplier;
      const incoming = [
        ...proc.edges.filter(
          (edge) => edge.from && edge.to === nodeId && edge.data.includes(dataId),
        ),
        ...project.links.filter((link) => link.toNode === nodeId && link.data.includes(dataId)),
      ];
      editor.hidden = false;
      editor.innerHTML = `<strong>Выберите поставщика для проверки</strong>
        <div class="diag-actions">${incoming
          .map((route, i) =>
            action(
              'source-' + i,
              [
                processes.get(route.fromProcess)?.name,
                nodes.get(route.fromNode ?? route.from)?.name,
                route.condition || route.name,
              ]
                .filter(Boolean)
                .join(' · '),
              '',
              'link',
            ),
          )
          .join('')}
          ${action('edit', supplier ? 'Внешний ввод · ' + supplier : 'Свойства блока')}</div>`;
      incoming.forEach((route, i) => {
        editor.querySelector(`[data-diag="source-${i}"]`).onclick = () =>
          edit({ ...issue, edgeId: route.id, link: 'fromNode' in route });
      });
      editor.querySelector('button').focus();
    } else if (cmd.startsWith('connect-')) {
      const choice = candidates(project, proc, node, dataId)[Number(cmd.slice(8))];
      save(choice.apply, 'Передача данных настроена');
    } else if (cmd === 'fix' || cmd === 'edit') edit(issue);
  });
  dlg.addEventListener('close', () => dlg.remove(), { once: true });
  document.body.append(dlg);
  render(focus ? category(focus) : 'active');
  dlg.showModal();
  if (focus)
    dlg
      .querySelector(`[data-issue="${issues.indexOf(focus)}"]`)
      ?.scrollIntoView({ block: 'start' });
  return dlg;
}
