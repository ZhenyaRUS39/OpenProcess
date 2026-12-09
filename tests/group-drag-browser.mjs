import assert from 'node:assert/strict';

export async function checkGroupDrag(page, action, stored) {
  const title = id => page.locator('.op-node[data-id="' + id + '"] .op-node-title').first();
  const positions = async () => Object.fromEntries((await stored()).processes[0].nodes
    .map(n => [n.id, [n.x, n.y]]));
  const initial = await positions();
  const selected = () => page.locator('.op-node.is-selected').evaluateAll(nodes =>
    nodes.map(n => n.dataset.id).sort());
  const drag = async (locator, dx, dy) => {
    const b = await locator.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
  };
  const assertMove = (actual, moved) => {
    const delta = actual[moved[0]].map((v, i) => v - initial[moved[0]][i]);
    assert.ok(delta.every(v => Math.abs(v) > 2));
    for (const [id, before] of Object.entries(initial))
      assert.deepEqual(actual[id], before.map((v, i) => v + (moved.includes(id) ? delta[i] : 0)), id);
  };
  await title('intake').click();
  await title('normalize').click({ modifiers: ['Shift'] });
  assert.deepEqual(await selected(), ['intake', 'normalize']);
  await title('normalize').click({ modifiers: ['Shift'] });
  assert.deepEqual(await selected(), ['intake']);
  await title('normalize').click({ modifiers: ['Shift'] });
  const edge = page.locator('.op-edge-ink').first();
  const path = await edge.getAttribute('d');
  await drag(title('normalize'), 26, -20);
  await page.waitForFunction(old => document.querySelector('.op-edge-ink').getAttribute('d') !== old, path);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await edge.getAttribute('d'), path);
  assert.deepEqual(await positions(), initial);

  await drag(title('intake'), 38, 27);
  await page.mouse.up();
  const moved = await positions();
  assertMove(moved, ['intake', 'normalize']);
  await action('undo');
  assert.deepEqual(await positions(), initial);
  await action('redo');
  assert.deepEqual(await positions(), moved);
  await page.reload();
  await title('intake').waitFor();
  assert.deepEqual(await positions(), moved);

  const header = page.locator('.op-section-title').first();
  await drag(header, -32, 24);
  await page.mouse.up();
  const section = await positions();
  assertMove({ ...section, intake: initial.intake, normalize: initial.normalize }, ['price', 'stock-check']);
  assert.deepEqual(section.intake, moved.intake);
  assert.deepEqual(section.normalize, moved.normalize);
  await action('undo');
  assert.deepEqual(await positions(), moved);
  await action('close-panel');
  await page.keyboard.press('f');
  const from = await title('intake').boundingBox();
  const to = await title('normalize').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y - 45);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 5, { steps: 4 });
  await page.waitForSelector('.op-selection-rect');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  assert.deepEqual(await selected(), ['intake', 'normalize']);
  await action('close-panel');
  console.log('Group and section drag, selection, live routing, cancellation, undo/redo and persistence passed');
}
