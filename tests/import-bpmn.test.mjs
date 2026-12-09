import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeXml, addImportedProcesses } from '../web/import-bpmn.js';
import { removeEntity } from '../web/editing.js';

test('BPMN XML text is decoded using BOM and declared encoding', () => {
  const xml = '<?xml version="1.0"?><process name="Заказ"/>';
  assert.equal(decodeXml(Buffer.from(xml, 'utf8')), xml);
  assert.equal(decodeXml(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')])), xml);
  const legacy = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="windows-1251"?><n>'),
    Buffer.from([0xdf]),
    Buffer.from('</n>'),
  ]);
  assert.match(decodeXml(legacy), />Я</);
  assert.throws(() => decodeXml(Buffer.from([0xf0, 0x28, 0x8c, 0x28])));
});

test('import preview keeps the original project and independent arrays until confirmed', () => {
  const initial = {
    name: 'Работа',
    processes: [{ id: 'old' }],
    datasets: [{ id: 'previous' }],
    links: [],
    wiki: { text: 'Wiki' },
  };
  const extra = {
    name: 'Файл',
    processes: [{ id: 'new' }],
    datasets: [{ id: 'additional' }],
    links: [{ id: 'l' }],
  };
  const merged = addImportedProcesses(initial, extra);
  assert.equal(merged.name, 'Работа');
  assert.deepEqual(
    merged.processes.map((p) => p.id),
    ['old', 'new'],
  );
  assert.deepEqual(
    merged.datasets.map((d) => d.id),
    ['previous', 'additional'],
  );
  assert.deepEqual(initial.links, []);
  assert.deepEqual(initial.processes, [{ id: 'old' }]);
  assert.equal(merged.wiki, initial.wiki);
});

test('deleting an imported subprocess clears its parent navigation link', () => {
  const project = {
    processes: [
      { id: 'a', nodes: [{ id: 'n', childProcessId: 'b' }] },
      { id: 'b', nodes: [] },
    ],
    links: [],
  };
  removeEntity(project, project.processes[1], 'process', 'b');
  assert.equal(project.processes[0].nodes[0].childProcessId, undefined);
});
