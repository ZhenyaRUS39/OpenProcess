import test from 'node:test';
import assert from 'node:assert/strict';
import { demo } from '../web/seed.js';
import { removeEntity, applyNode, attachPayload } from '../web/editing.js';

test('deleting a boundary node removes its local and interprocess links', () => {
  const p = demo(),
    proc = p.processes[0];
  removeEntity(p, proc, 'node', 'approve');
  assert.equal(p.links.length, 0);
  assert.equal(
    proc.edges.some((e) => e.to === 'approve'),
    false,
  );
});
test('changing a node interface also trims incompatible payloads', () => {
  const p = demo(),
    proc = p.processes[0],
    n = proc.nodes.find((n) => n.id === 'normalize');
  applyNode(p, proc, n, { ...n, outputs: ['order'] });
  assert.deepEqual(proc.edges.find((e) => e.to === 'stock-check').data, []);
  assert.deepEqual(proc.edges.find((e) => e.to === 'price').data, ['order']);
});
test('edge data is registered on both endpoints without duplication', () => {
  const proc = demo().processes[0],
    e = proc.edges[0];
  e.data.push('total');
  attachPayload(proc, e);
  attachPayload(proc, e);
  assert.deepEqual(proc.nodes[0].outputs, ['raw', 'total']);
  assert.deepEqual(proc.nodes[1].inputs, ['raw', 'total']);
});
