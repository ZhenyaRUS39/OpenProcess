// Run against the packaged application with an isolated project and a local AI fixture.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { checkBpmn } from './bpmn-browser.mjs';
import { checkBpmnImport } from './bpmn-import-browser.mjs';
import { checkGroupDrag } from './group-drag-browser.mjs';
import { checkLineageExamples } from './lineage-examples-browser.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const app = process.env.OPENPROCESS_TEST_EXE || fileURLToPath(new URL('../OpenProcess.exe', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'openprocess-ui-'));
let sentProject;
let sentKey;
const ai = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  sentProject = JSON.parse(JSON.parse(body).messages[1].content);
  sentKey = req.headers.authorization;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      choices: [{ message: { content: '# Модель заказа\n\nЗаявка поступает в блок приёма.' } }],
    }),
  );
});
ai.listen(0, '127.0.0.1');
await once(ai, 'listening');
const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const child = spawn(app, ['--no-browser', '--port', String(port), '--data-dir', dir], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    OPENPROCESS_AI_URL: '',
    OPENPROCESS_AI_MODEL: '',
    OPENPROCESS_AI_KEY: '',
  },
});
let log = '';
child.stderr.on('data', (s) => (log += s));
const origin = 'http://127.0.0.1:' + port;
let browser;
try {
  for (let i = 0; i < 80; i++) {
    if (
      await fetch(origin + '/api/status')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    if (child.exitCode !== null) throw Error('Executable stopped: ' + log);
    await delay(90);
  }
  browser = await chromium.launch({
    executablePath: process.env.OPENPROCESS_BROWSER || undefined,
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const action = (a) =>
    page
      .locator('button[data-action="' + a + '"]:visible')
      .first()
      .click();
  const saveDialog = () => page.locator('#dialog [type=submit]').click();
  const stored = async () => {
    await page.waitForFunction(
      () => document.querySelector('.save-status')?.textContent === 'Сохранено',
    );
    return (await (await fetch(origin + '/api/project')).json()).project;
  };
  await page.goto(origin);
  await page.waitForSelector('.op-node');
  const finance = await stored();
  await action('network-settings');
  await page.getByLabel('Порт при запуске').fill(String(port));
  await page.getByLabel('Включить MCP для агентов').check();
  await saveDialog();
  const keyField = page.getByLabel('Новый токен MCP');
  await keyField.waitFor();
  assert.equal((await keyField.inputValue()).length,64);
  assert.ok((await page.getByLabel('Адрес MCP · Streamable HTTP').inputValue()).endsWith(':' + port + '/mcp'));
  await action('close-dialog');
  await action('network-settings');
  await page.getByLabel('Порт при запуске').waitFor({state:'visible'});
  assert.equal(await keyField.count(),0);
  await page.getByLabel('Включить MCP для агентов').uncheck();
  await saveDialog();
  await page.getByLabel('Адрес MCP · Streamable HTTP').waitFor({state:'detached'});
  await action('close-dialog');
  assert.equal(finance.name, 'Корпус Б · Финансовый контроль строительства');
  assert.equal(finance.processes.length, 4);
  await page.locator('.op-node[data-id="fin-budget"]').press('Space');
  assert.match(await page.locator('#inspector').innerText(), /ИЗ-06[\s\S]*120 \+ 6 = 126/);
  await action('close-panel');
  if (process.env.OPENPROCESS_FINANCE_SCREENSHOT)
    await page.screenshot({ path: process.env.OPENPROCESS_FINANCE_SCREENSHOT });
  await checkLineageExamples(page, action, saveDialog, stored);
  await action('examples');
  await page.getByLabel('Пример', { exact: true }).selectOption('concrete-acceptance');
  await action('close-dialog');
  assert.equal((await stored()).name, finance.name);
  await action('examples');
  await page.getByLabel('Пример', { exact: true }).selectOption('concrete-acceptance');
  await saveDialog();
  await page.getByRole('heading', { name: '1. Подготовка захватки' }).waitFor();
  const concrete = await stored();
  assert.equal(concrete.processes.length, 3);
  await page.locator('.op-node[data-id="qc-review"]').press('Space');
  assert.match(await page.locator('#inspector').innerText(), /ГТ-17[\s\S]*1 из 2 подписей/);
  await action('close-panel');
  if (process.env.OPENPROCESS_CONCRETE_SCREENSHOT) {
    await page.locator('[data-process="qc-placing"]').click();
    await page.getByRole('heading', { name: '2. Поставки, укладка и образцы' }).waitFor();
    await page.screenshot({ path: process.env.OPENPROCESS_CONCRETE_SCREENSHOT });
  }
  await page.reload();
  await page.getByRole('heading', { name: '1. Подготовка захватки' }).waitFor();
  for (const [sample, pid, node, data, sources] of [
    [finance, 'fin-outlook', 'fin-decision', 'fin-decision', ['fin-budget-start', 'fin-acts-in', 'fin-check', 'fin-fix', 'fin-cert', 'fin-actual-out', 'fin-bank-in', 'fin-match', 'fin-debt', 'fin-need', 'fin-risks']],
    [concrete, 'qc-accept', 'qc-accept-out', 'qc-archive', ['qc-drawing', 'qc-delivery', 'qc-identify', 'qc-label', 'qc-handover', 'qc-lab-source', 'qc-test', 'qc-verify', 'qc-judge']],
  ]) {
    const reply = await fetch(origin + '/api/trace', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: sample, processId: pid, nodeId: node, dataId: data, direction: 'upstream' }),
    });
    assert.equal(reply.status, 200);
    const trace = await reply.json();
    for (const id of sources) assert.ok(trace.nodes.includes(id), id);
    assert.equal(new Set(trace.steps.map(s => s.processId)).size, sample.processes.length);
    const checks = sample === finance
      ? [['fin-check', '12 000 = 1,2'], ['fin-cert', '7,2'], ['fin-actual-out', '39,2'],
         ['fin-match', 'П-12'], ['fin-debt', '3,8'], ['fin-need', '3,8 − 0,8 = 3']]
      : [['qc-identify', 'У-08'], ['qc-label', 'ТН-08 / П-408'], ['qc-handover', 'ЛА-102'],
         ['qc-lab-source', '31,8 МПа'], ['qc-test', 'Б17-Б / П-408 / 31,8'], ['qc-verify', '2 из 2']];
    for (const [id, record] of checks)
      assert.ok(trace.steps.find(s => s.nodeId === id)?.transformation.includes(record), id);
  }
  await action('examples');
  await page.getByLabel('Пример', { exact: true }).selectOption('order');
  await saveDialog();
  await page.getByRole('heading', { name: 'Обработка заказа', exact: true }).waitFor();
  await action('undo');
  assert.equal((await stored()).name, concrete.name);
  await action('redo');
  await page.getByRole('heading', { name: 'Обработка заказа', exact: true }).waitFor();
  console.log('Construction examples, persistence, undo and cross-process lineage passed');
  assert.equal(await page.locator('.op-node').count(), 5);
  await stored();
  if (process.env.OPENPROCESS_SCREENSHOT)
    await page.screenshot({ path: process.env.OPENPROCESS_SCREENSHOT });
  console.log('Packaged application opened the order diagram');
  await checkGroupDrag(page, action, stored);

  await page.locator('[data-visible="raw"]').click();
  assert.match(await page.locator('[data-visible="raw"]').getAttribute('title'), /Приглушены/);
  await page.locator('[data-visible="raw"]').click();
  assert.equal(await page.locator('.op-edge').count(), 4);
  await page.locator('[data-visible="raw"]').click();
  await action('trace');
  await page.locator('#traceStart').selectOption('approve');
  await page.locator('#traceData').selectOption('result');
  await action('run-trace');
  await page.waitForSelector('[data-trace-jump="shipping"]');
  assert.equal(await page.locator('.step-row').count(), 7);
  await page.locator('[data-trace-jump="shipping"]').last().click();
  assert.equal(await page.locator('h1').innerText(), 'Отгрузка заказа');
  await action('diagram');
  await page.locator('[data-process="orders"]').click();
  console.log('Data filtering and cross-process lineage passed');

  await action('add-data');
  await page.locator('input[name=name]').fill('Артикул');
  await saveDialog();
  await action('add-node');
  await page.locator('input[name=name]').fill('Контроль');
  await page.locator('input[name=inputs][value=order]').check();
  await page.locator('input[name=outputs][value=total]').check();
  await page.locator('textarea[name=transformation]').fill('Проверяет стоимость.');
  await page.getByText('Зависимости выходов от входов', { exact: true }).click();
  await page.locator('input[name=manual]').check();
  await page.locator('[data-rule]').check();
  await saveDialog();
  let project = await stored();
  const added = project.processes[0].nodes.find((n) => n.name === 'Контроль');
  assert.deepEqual(added.rules, [{ input: 'order', output: 'total' }]);
  // An outstanding layout must preserve the object edited by an already-open form.
  let releaseLayout;
  const gate = new Promise((resolve) => {
    releaseLayout = resolve;
  });
  await page.route(
    '**/api/layout',
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await action('layout');
  await action('edit-selection');
  const layoutReady = page.waitForResponse('**/api/layout');
  releaseLayout();
  await layoutReady;
  await page.locator('input[name=name]').fill('Контроль суммы');
  await saveDialog();
  assert.equal(
    (await stored()).processes[0].nodes.find((n) => n.id === added.id).name,
    'Контроль суммы',
  );
  await action('add-more');
  await action('add-section');
  await page.locator('input[name=name]').fill('Контроль качества');
  await page.locator('input[name=members][value="' + added.id + '"]').check();
  await saveDialog();
  await action('add-more');
  await action('add-note');
  await page.locator('textarea[name=text]').fill('Проверка на входе');
  await saveDialog();
  await action('undo');
  await action('redo');
  await action('layout');
  project = await stored();
  assert.equal(project.processes[0].notes[0].text, 'Проверка на входе');
  assert.equal(project.processes[0].notes[0].style, 'text');
  assert.ok(project.processes[0].nodes.find((n) => n.id === added.id).section);
  console.log('Node rules, sections, notes, undo/redo and layout passed');

  await action('wiki');
  await action('wiki-settings');
  const lock = page.getByLabel('Заблокировать редактирование');
  assert.ok(await lock.isChecked());
  assert.ok(await page.getByLabel('API-ключ', { exact: true }).isDisabled());
  await lock.uncheck();
  await page.getByLabel('Адрес API').fill('http://127.0.0.1:' + ai.address().port + '/chat/completions');
  await page.getByLabel('Модель', { exact: true }).fill('ui-test');
  await page.getByLabel('API-ключ', { exact: true }).fill('first-fixture-key');
  await saveDialog();
  await page.getByRole('button', { name: 'Сформировать Wiki' }).waitFor();
  const colleague = await browser.newPage();
  await colleague.goto(origin);
  await colleague.getByRole('button', { name: 'Wiki', exact: true }).click();
  await colleague.getByRole('button', { name: 'Настройки API', exact: true }).click();
  const colleagueKey = colleague.getByLabel('API-ключ', { exact: true });
  assert.ok(await colleagueKey.isDisabled());
  assert.equal(await colleagueKey.inputValue(), '');
  assert.equal(await colleagueKey.getAttribute('placeholder'), '********');
  assert.ok(await colleague.getByRole('button', { name: 'Сохранить настройки' }).isDisabled());
  await colleague.getByLabel('Заблокировать редактирование').uncheck();
  await colleagueKey.fill('second-fixture-key');
  await colleague.getByRole('button', { name: 'Сохранить настройки' }).click();
  await colleague.getByRole('button', { name: 'Сформировать Wiki' }).waitFor();
  await colleague.close();
  await saveDialog();
  await page.waitForSelector('#wikiText h2');
  assert.equal(sentKey, 'Bearer second-fixture-key');
  assert.equal(sentProject.name, project.name);
  await action('close-dialog');
  project = await stored();
  assert.ok(project.wiki.text.includes('Модель заказа'));
  await action('export');
  const pending = page.waitForEvent('download');
  await action('excel');
  const excel = await pending;
  const bytes = await readFile(await excel.path());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  await action('export');
  const jsonFile = page.waitForEvent('download');
  await action('json');
  const file = await (await jsonFile).path();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), project);
  await page.locator('#file').setInputFiles({
    name: 'project.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...project, name: 'Восстановленная модель' })),
  });
  await page.waitForSelector('#dialog [type=submit]');
  await saveDialog();
  project = await stored();
  assert.equal(project.name, 'Восстановленная модель');
  await page.reload();
  await page.waitForSelector('.op-node');
  await action('wiki');
  assert.match(await page.locator('#wikiText').innerText(), /Заявка поступает/);
  await action('close-dialog');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
  });
  const pdf = await page.pdf({ preferCSSPageSize: true });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length, 1);
  // The browser UI must remain operable on a compact viewport.
  await page.setViewportSize({ width: 390, height: 780 });
  await action('toggle-nav');
  await page.locator('[data-process="shipping"]').click();
  assert.equal(await page.locator('h1').innerText(), 'Отгрузка заказа');
  assert.deepEqual(errors, []);
  console.log(
    'Wiki through the local AI fixture, saved Wiki, XLSX, JSON round-trip, PDF and mobile navigation passed',
  );
  await checkBpmn(page, origin);
  await checkBpmnImport(page, origin);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (child.exitCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  await new Promise((r) => ai.close(r));
  await rm(dir, { recursive: true, force: true });
}
