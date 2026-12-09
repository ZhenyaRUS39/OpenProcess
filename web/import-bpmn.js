import { api, esc, button } from './ui.js';
import { uid } from './seed.js';

const limit = 4 * 1024 * 1024;

export function decodeXml(bytes) {
  const b = new Uint8Array(bytes);
  let encoding = 'utf-8';
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0x3c && b[1] === 0)) encoding = 'utf-16le';
  else if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0 && b[1] === 0x3c)) encoding = 'utf-16be';
  else if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) {
    const declaration = new TextDecoder('latin1').decode(b.subarray(0, 512));
    const match = /^<\?xml\b[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i.exec(declaration);
    if (match) encoding = match[1];
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(b);
  } catch {
    throw new Error('Не удалось прочитать кодировку XML. Сохраните BPMN-файл в UTF-8.');
  }
}

export function addImportedProcesses(current, imported) {
  return {
    ...current,
    processes: [...current.processes, ...imported.processes],
    datasets: [...current.datasets, ...imported.datasets],
    links: [...current.links, ...imported.links],
  };
}

function fitsRequest(obj) {
  if (new Blob([JSON.stringify(obj)]).size > limit)
    throw new Error('Размер запроса превышает 4 МиБ. Импортируйте меньшую схему.');
}

export function setupBpmnImport(input, { modal, project, stamp, apply }) {
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    modal(
      'Чтение BPMN',
      '<p id="bpmnPending" class="muted" role="status">Читаем элементы, связи и расположение фигур…</p>',
      null,
      { kicker: file.name, foot: button('close-dialog', 'Отмена', 'x') },
    );
    const pending = document.getElementById('bpmnPending');
    const active = (element) => element.isConnected && element.closest('dialog')?.open;
    try {
      if (file.size > limit) throw new Error('Размер файла превышает 4 МиБ.');
      const payload = {
        xml: decodeXml(await file.arrayBuffer()),
        prefix: uid('import'),
        fileName: file.name,
      };
      fitsRequest(payload);
      const result = await api('import-bpmn', payload);
      if (!active(pending)) return;
      const imported = result.project;
      if (!imported?.processes?.length) throw new Error('В файле не найдены процессы для импорта.');
      const rows = imported.processes
        .map(
          (p) =>
            '<li><strong>' +
            esc(p.name) +
            '</strong><span>Блоки · ' +
            p.nodes.length +
            '　Стрелки · ' +
            p.edges.length +
            '</span></li>',
        )
        .join('');
      const warnings = result.warnings || [];
      const notice = warnings.length
        ? '<details class="import-warnings" open><summary>Особенности переноса · ' +
          warnings.length +
          '</summary><ul>' +
          warnings.map((w) => '<li>' + esc(w) + '</li>').join('') +
          '</ul></details>'
        : '';
      const html =
        '<div id="bpmnPreview"><p>Процессы из файла будут добавлены в проект «' +
        esc(project().name) +
        '».</p><ul class="import-processes">' +
        rows +
        '</ul><p class="muted">Наборы данных · ' +
        imported.datasets.length +
        '</p>' +
        notice +
        '</div>';
      modal(
        'Импорт BPMN',
        html,
        async (f) => {
          const preview = f.querySelector('#bpmnPreview'),
            before = project(),
            version = stamp();
          const merged = addImportedProcesses(before, imported);
          fitsRequest({ project: merged, revision: Number.MAX_SAFE_INTEGER });
          await api('validate', { project: merged });
          if (!active(preview)) return false;
          if (before !== project() || version !== stamp())
            throw new Error('Проект изменился во время проверки. Нажмите «Добавить процессы» ещё раз.');
          apply(merged, imported.processes[0].id);
        },
        { wide: true, kicker: file.name, save: 'Добавить процессы' },
      );
    } catch (e) {
      if (active(pending))
        modal('Ошибка импорта BPMN', '<p>' + esc(e.message) + '</p>', null, { kicker: file.name });
    }
  });
}
