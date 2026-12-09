import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bindGeometry } from '../web/geometry.js';

const bytes = await readFile(new URL('../web/geometry.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(bytes);
const canvas = bindGeometry(instance.exports);

const box = { x: 10, y: 20, w: 200, h: 100 };

test('BPMN anchors lie on the symbol contour and remain draggable away from the cardinal points', () => {
  for (const contour of ['ellipse', 'diamond']) {
    const symbol={x:40,y:10,w:86,h:52,contour};
    for (const side of ['left','right','top','bottom']) {
      const port={side,t:.22}, point=canvas.portPoint(symbol,port);
      const dx=(point.x-symbol.x-symbol.w/2)/(symbol.w/2), dy=(point.y-symbol.y-symbol.h/2)/(symbol.h/2);
      const radius=contour==='ellipse'?Math.hypot(dx,dy):Math.abs(dx)+Math.abs(dy);
      assert.ok(Math.abs(radius-1)<1e-9,contour+' '+side);
      const snap=canvas.nearestPort(symbol,point);
      assert.equal(snap.side,side);
      assert.ok(Math.abs(snap.t-port.t)<1e-9);
      const routed=canvas.routeOrthogonal(symbol,port,{...box,x:400},{side:'left',t:.7},[]);
      assert.deepEqual(routed[0],point);
    }
  }
});

test('anchors follow the cursor along the nearest perimeter segment', () => {
  const port = canvas.nearestPort(box, { x: 207, y: 45 });
  assert.deepEqual(port, { side: 'right', t: 0.25 });
  assert.deepEqual(canvas.portPoint(box, port), { x: 210, y: 45 });
});

test('orthogonal connections route around an intervening activity', () => {
  const blocker = { x: 250, y: 30, w: 150, h: 100 };
  const destination = { x: 470, y: 40, w: 200, h: 100 };
  const points = canvas.routeOrthogonal(
    box,
    { side: 'right', t: 0.5 },
    destination,
    { side: 'left', t: 0.5 },
    [blocker],
  );
  assert.deepEqual(points[0], { x: 210, y: 70 });
  assert.deepEqual(points.at(-1), { x: 470, y: 90 });
  for (const [index, end] of points.entries()) {
    if (!index) continue;
    const start = points[index - 1];
    assert.ok(start.x === end.x || start.y === end.y);
    assert.ok(!canvas.intersectsInterior(start, end, blocker));
  }
});

test('perpendicular lines bridge only at interior crossings', () => {
  const path = canvas.orthogonalPath(
    [
      { x: 0, y: 40 },
      { x: 100, y: 40 },
    ],
    [
      [
        { x: 60, y: 0 },
        { x: 60, y: 90 },
      ],
    ],
  );
  assert.match(path, /[aAqQcC]/);
  const meeting = canvas.orthogonalPath(
    [
      { x: 0, y: 40 },
      { x: 100, y: 40 },
    ],
    [
      [
        { x: 0, y: 0 },
        { x: 0, y: 40 },
      ],
    ],
  );
  assert.doesNotMatch(meeting, /[aAqQcC]/);
});

test('a loop returning to the same anchor has a visible enclosed area', () => {
  const anchor = { side: 'right', t: 0.6 };
  const points = canvas.routeOrthogonal(box, anchor, box, anchor);
  assert.deepEqual(points[0], points.at(-1));
  const ys = points.map((p) => p.y);
  assert.ok(Math.max(...ys) - Math.min(...ys) > 16);
  assert.ok(points.every((p, i) => !i || !canvas.intersectsInterior(points[i - 1], p, box)));
});

test('parallel connections keep manual anchors and take individually selectable lanes around obstacles', () => {
  const from = { side: 'right', t: 0.29 },
    to = { side: 'left', t: 0.29 },
    end = { ...box, x: 440 };
  for (const obstacles of [[], [{ x: 290, y: 18, w: 65, h: 82 }]]) {
    const paths = [0, 1, 2].map((i) => canvas.routeOrthogonal(box, from, end, to, obstacles, i));
    assert.equal(new Set(paths.map((path) => JSON.stringify(path))).size, 3);
    for (const points of paths) {
      assert.deepEqual(points[0], canvas.portPoint(box, from));
      assert.deepEqual(points.at(-1), canvas.portPoint(end, to));
      assert.ok(points.every((p, i) => !i || p.x === points[i - 1].x || p.y === points[i - 1].y));
      assert.ok(
        points.every(
          (p, i) => !i || obstacles.every((b) => !canvas.intersectsInterior(points[i - 1], p, b)),
        ),
      );
    }
    const centers = paths.map(
      (path) =>
        path.find(
          (p, i) =>
            i &&
            p.y === path[i - 1].y &&
            Math.min(p.x, path[i - 1].x) < 315 &&
            Math.max(p.x, path[i - 1].x) > 315,
        )?.y,
    );
    assert.ok(centers.every(Number.isFinite));
    assert.ok(
      centers.every((y, i) => centers.every((other, j) => i === j || Math.abs(y - other) >= 16)),
    );
  }
});
