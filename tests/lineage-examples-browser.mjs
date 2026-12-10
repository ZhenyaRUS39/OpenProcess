import assert from 'node:assert/strict';

export async function checkLineageExamples(page, action, saveDialog, stored) {
  const original = (await stored()).name;
  const samples = [
    ['video-startup', 'play-p2', 'play-data-decision', 'play',
      ['raw', 'parse', 'dedupe', 'filter', 'utc', 'pairs', 'elapsed', 'seconds', 'flags', 'ratio', 'decision'], '23,33'],
    ['receivables-aging', 'ar-p2', 'ar-data-net', 'ar',
      ['raw', 'register', 'post', 'cutoff', 'match', 'open', 'days', 'bands', 'totals', 'risk', 'net'], '135 500'],
    ['arithmetic-lineage', 'math', 'value-f', 'math', ['a', 'b', 'c', 'd', 'e', 'f'], '20 + 6 = 26'],
  ];
  const rows = page.locator('.step-row button');
  const traceIds = () => rows.evaluateAll(buttons => buttons.map(button => button.dataset.node));

  for (const [id, process, output, prefix, keys, result] of samples) {
    const expected = keys.map(key => prefix + '-' + key);
    await action('examples');
    await page.getByLabel('Пример', { exact: true }).selectOption(id);
    await saveDialog();
    await page.locator('[data-process="' + process + '"]').click();
    const model = await stored();
    assert.equal(model.links.length, id === 'arithmetic-lineage' ? 0 : 1);
    await page.locator('.op-node[data-id="' + expected.at(-1) + '"]').press('Space');
    await page.locator('#inspector [data-action="trace"]').click();
    assert.equal(await page.locator('#traceData').inputValue(), output);
    await page.locator('#traceDirection').selectOption('upstream');
    await action('run-trace');
    await page.waitForFunction(count => document.querySelectorAll('.step-row').length === count, expected.length);
    const ids = await traceIds();
    assert.equal(ids[0], expected[0]);
    assert.equal(ids.at(-1), expected.at(-1));
    if (id === 'arithmetic-lineage') {
      assert.deepEqual(new Set(ids), new Set(expected));
      assert.ok(ids.indexOf('math-b') < ids.indexOf('math-e'));
      assert.ok(ids.indexOf('math-c') < ids.indexOf('math-d'));
    } else {
      assert.deepEqual(ids, expected);
      assert.equal(new Set(await rows.evaluateAll(buttons => buttons.map(b => b.dataset.traceJump))).size, 2);
    }
    assert.ok((await page.locator('.step-row').last().innerText()).includes(result));

    if (id === 'arithmetic-lineage') {
      await page.locator('#traceStart').selectOption('math-a');
      await page.locator('#traceData').selectOption('value-a');
      await page.locator('#traceDirection').selectOption('downstream');
      await action('run-trace');
      await page.waitForSelector('.step-row [data-node="math-f"]');
      assert.deepEqual(new Set(await traceIds()), new Set(expected));
    }
    await page.locator('#traceDirection').selectOption('both');
    await action('close-panel');
    await action('undo');
    assert.equal((await stored()).name, original);
  }
  console.log('Verified all three embedded lineage examples from the final output and both arithmetic branches');
}
