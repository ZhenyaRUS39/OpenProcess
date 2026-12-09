import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function checkBpmnImport(page, origin) {
  const example = fileURLToPath(new URL('../examples/order-approval.bpmn', import.meta.url));
  const projectUrl = origin + '/api/project';
  const read = async () => (await fetch(projectUrl)).json();
  const baseline = JSON.parse(await readFile(new URL('../examples/order-fulfillment.json', import.meta.url), 'utf8'));
  const reset = await fetch(projectUrl, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: baseline, revision: (await read()).revision }),
  });
  assert.ok(reset.ok);
  await page.reload();
  await page.locator('.op-node').first().waitFor();
  const prior = await read();
  const input = page.locator('#bpmnFile');
  const dialog = page.locator('#dialog');
  const accept = dialog.getByRole('button', { name: 'Добавить процессы', exact: true });
  const conversion = () => page.waitForResponse(r =>
    new URL(r.url()).pathname === '/api/import-bpmn' && r.request().method() === 'POST');
  const select = async file => {
    const pending = conversion();
    await input.setInputFiles(file);
    return pending;
  };
  // Open the real native file picker on the first import.
  const open = page.locator('button[data-action="import-bpmn"]:visible').first();
  const chooser = page.waitForEvent('filechooser');
  await open.click();
  const firstPreview = conversion();
  await (await chooser).setFiles(example);
  assert.equal((await firstPreview).status(), 200);
  await accept.waitFor();
  assert.match(await dialog.innerText(), /Согласование заказа/);
  if (process.env.OPENPROCESS_IMPORT_IMAGE) {
    const dir = new URL('../docs/images/', import.meta.url);
    await mkdir(dir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: fileURLToPath(new URL('bpmn-import.png', dir)), animations: 'disabled' });
  }
  await dialog.locator('[data-action="close-dialog"]').first().click();
  assert.deepEqual(await read(), prior, 'Closing preview must preserve the active project and revision');

  const malformed = { name: 'broken.bpmn', mimeType: 'application/xml', buffer: Buffer.from('<broken') };
  const failure = await select(malformed);
  assert.ok([400, 422].includes(failure.status()));
  await dialog.getByRole('heading', { name: 'Ошибка импорта BPMN' }).waitFor();
  assert.equal(await accept.isVisible(), false);
  await dialog.locator('[data-action="close-dialog"]').first().click();
  assert.deepEqual(await read(), prior, 'Malformed input must leave the active project untouched');

  async function confirm() {
    assert.equal((await select(example)).status(), 200);
    const committed = page.waitForResponse(r =>
      r.url() === projectUrl && r.request().method() === 'PUT');
    await accept.click();
    assert.equal((await committed).status(), 200);
    await page.waitForFunction(() => document.querySelector('.save-status')?.textContent === 'Сохранено');
    return (await read()).project;
  }
  const first = await confirm();
  const oldProcessCount = prior.project.processes.length;
  assert.equal(first.processes.length, oldProcessCount + 1);
  assert.equal(first.name, prior.project.name);
  assert.deepEqual(first.processes.slice(0, oldProcessCount), prior.project.processes);
  assert.deepEqual(first.datasets.slice(0, prior.project.datasets.length), prior.project.datasets);
  const imported = first.processes.at(-1);
  assert.equal(imported.name, 'Согласование заказа');
  await page.reload();
  await page.locator(`[data-process="${imported.id}"]`).click();
  assert.equal(await page.locator('h1').innerText(), imported.name);
  const choice = imported.nodes.find(n => n.sourceId === 'Decision');
  assert.equal(await page.locator(`.op-node[data-id="${choice.id}"]`).getAttribute('data-bpmn-type'), 'exclusive');
  const decisionEdge = imported.edges.find(e => e.sourceId === 'Approve');
  const tooltip = await page.locator(`.op-edge[data-id="${decisionEdge.id}"] title`).textContent();
  assert.match(tooltip, /Согласован/);
  assert.ok(tooltip.includes(decisionEdge.condition));
  const second = await confirm();
  assert.equal(second.processes.length, oldProcessCount + 2);
  assert.deepEqual(second.processes.slice(0, -1), first.processes);
  const again = second.processes.at(-1);
  assert.equal(again.sourceId, imported.sourceId);
  const ids = process => [process.id, ...process.nodes.map(n => n.id), ...process.edges.map(e => e.id)];
  const firstIds = new Set(ids(imported));
  assert.ok(ids(again).every(id => !firstIds.has(id)), 'Repeated imports should get fresh IDs');
  const validated = await fetch(origin + '/api/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: second }),
  });
  assert.equal(validated.status, 200);
  for (const [action, expected] of [['undo', first], ['redo', second]]) {
    const commit = page.waitForResponse(r => r.url() === projectUrl && r.request().method() === 'PUT');
    await page.locator(`#toolbar [data-action="${action}"]`).click();
    assert.equal((await commit).status(), 200);
    assert.deepEqual((await read()).project, expected, 'A complete import must be one undoable change');
  }
  await page.reload();
  await page.locator(`[data-process="${again.id}"]`).waitFor();
  assert.deepEqual((await read()).project, second);
  console.log('BPMN XML preview, cancel/error, two independent imports and persistence passed');
}
