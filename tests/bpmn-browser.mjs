import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function checkBpmn(page, origin) {
  const example = JSON.parse(await readFile(new URL('../examples/order-fulfillment.json', import.meta.url), 'utf8'));
  const resource = origin + '/api/project';
  const read = async () => (await fetch(resource)).json();
  const { revision } = await read();
  const response = await fetch(resource, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: example, revision }),
  });
  assert.ok(response.ok, await response.text());
  await page.setViewportSize({ width: 1540, height: 940 });
  await page.reload();
  const node = id => page.locator(`.op-node[data-id="${id}"]`);
  const fold = (id, field) => node(id).locator(`[data-disclosure="${field}"]`);
  const action = name => page.locator(`button[data-action="${name}"]:visible`).first().click();
  const placeOnCanvas = async () => {
    const spot = await page.locator('.op-diagram').evaluate(canvas => {
      const rect = canvas.getBoundingClientRect();
      for (const row of [0.73, 0.56, 0.25, 0.85, 0.36]) {
        for (const col of [0.14, 0.42, 0.65, 0.84]) {
          const x = rect.left + col * rect.width, y = rect.top + row * rect.height;
          const hit = document.elementFromPoint(x, y);
          if (hit?.closest('.op-diagram') === canvas && !hit.closest('[data-kind]')) return { x, y };
        }
      }
    });
    assert.ok(spot, 'An empty canvas area must be available for placing a shape');
    await page.mouse.click(spot.x, spot.y);
  };
  const dialog = page.locator('#dialog');
  const submit = () => dialog.locator('[type=submit]').click();
  const saved = async () => {
    await page.waitForFunction(() => document.querySelector('.save-status')?.textContent === 'Сохранено');
    return (await read()).project.processes[0];
  };
  const screenshot = async filename => {
    if (!process.env.OPENPROCESS_DOC_IMAGES) return;
    const dir = new URL('../docs/images/', import.meta.url);
    await mkdir(dir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: fileURLToPath(new URL(filename, dir)), animations: 'disabled' });
  };
  await node('choice').waitFor();
  assert.equal(await node('choice').getAttribute('data-bpmn-type'), 'exclusive');
  assert.equal(await node('split').getAttribute('data-bpmn-type'), 'parallel');
  await action('fit');
  await screenshot('bpmn-editor.png');
  await action('bpmn-palette');
  const types = page.locator('button[data-bpmn-type]:visible');
  assert.deepEqual((await types.evaluateAll(items => items.map(item => item.dataset.bpmnType))).sort(),
    ['task','subprocess','start','intermediate','end','message','timer','exclusive','parallel','inclusive','eventBased','ellipse'].sort());
  await screenshot('bpmn-palette.png');
  await page.locator('button[data-bpmn-type="timer"]:visible').click();
  await placeOnCanvas();
  await dialog.locator('input[name=name]').fill('Срок оплаты');
  await dialog.locator('input[name=inputs][value=request]').check();
  await dialog.locator('input[name=outputs][value=decision]').check();
  await submit();
  let flow = await saved();
  const created = flow.nodes.find(n => n.name === 'Срок оплаты');
  assert.equal(created.bpmnType, 'timer');
  assert.deepEqual(created.inputs, ['request']);
  assert.deepEqual(created.outputs, ['decision']);
  await action('bpmn-replace');
  await page.locator('button[data-bpmn-type="message"]:visible').click();
  assert.equal((await saved()).nodes.find(n => n.id === created.id).bpmnType, 'message');
  await action('bpmn-append');
  await page.locator('button[data-bpmn-type="ellipse"]:visible').click();
  await placeOnCanvas();
  await dialog.locator('input[name=name]').fill('Ожидание ответа');
  await dialog.locator('input[name=inputs][value=decision]').check();
  await submit();
  flow = await saved();
  const following = flow.nodes.find(n => n.name === 'Ожидание ответа');
  assert.equal(following.bpmnType, 'ellipse');
  assert.ok(flow.edges.some(e => e.from === created.id && e.to === following.id && e.data.includes('decision')));
  // Both disclosure controls must change only their own flag, even after a reload.
  assert.equal(await fold('inspect', 'inputs').getAttribute('aria-expanded'), 'false');
  await fold('inspect', 'inputs').click();
  await fold('inspect', 'outputs').click();
  flow = await saved();
  assert.deepEqual([flow.nodes.find(n => n.id === 'inspect').collapsedInputs,
    flow.nodes.find(n => n.id === 'inspect').collapsedOutputs], [false, false]);
  await page.reload();
  assert.equal(await fold('inspect', 'inputs').getAttribute('aria-expanded'), 'true');
  await fold('inspect', 'outputs').click();
  await saved();
  await page.reload();
  assert.equal(await fold('inspect', 'inputs').getAttribute('aria-expanded'), 'true');
  assert.equal(await fold('inspect', 'outputs').getAttribute('aria-expanded'), 'false');
  // Draw an actual wire between the contours of two different BPMN shapes.
  await action('fit');
  const source = node('choice');
  await source.locator('.op-card').hover();
  const from = await source.locator('[data-port="top"]').boundingBox();
  const to = await node('rejected-end').locator('[data-port="top"]').boundingBox();
  assert.ok(from && to, 'BPMN shapes should expose perimeter anchors');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up();
  await submit();
  flow = await saved();
  const edge = flow.edges.at(-1);
  assert.equal(edge.from, 'choice');
  assert.equal(edge.to, 'rejected-end');
  assert.equal(edge.fromPort.side, 'top');
  assert.equal(edge.toPort.side, 'top');
  console.log('BPMN palette, placement, type editing, independent data sections and perimeter wiring passed');
}
