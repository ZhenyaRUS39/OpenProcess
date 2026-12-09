const sides = ['left', 'right', 'top', 'bottom'];
const contours = {ellipse:1, diamond:2, rounded:3};
const decode = new TextDecoder();

// Only the numeric wire format lives here. Routes and SVG crossing arcs are computed in Rust.
export function bindGeometry(wasm) {
  function input(size) {
    const ptr = wasm.input_buffer(size);
    return new Float64Array(wasm.memory.buffer, ptr, size);
  }
  function numbers(count) {
    return new Float64Array(wasm.memory.buffer, wasm.result_ptr(), count);
  }
  function nearestPort(b, p) {
    wasm.nearest_port(b.x, b.y, b.w, b.h, p.x, p.y, contours[b.contour] || 0);
    const [side, t] = numbers(2);
    return { side: sides[side], t };
  }
  function portPoint(b, port) {
    wasm.port_point(b.x, b.y, b.w, b.h, sides.indexOf(port.side), port.t ?? 0.5, contours[b.contour] || 0);
    const [x, y] = numbers(2);
    return { x, y };
  }
  function routeOrthogonal(from, fromPort, to, toPort, obstacles = [], lane = 0) {
    const buffer = input(12 + 4 * obstacles.length);
    buffer.set([
      from.x,
      from.y,
      from.w,
      from.h,
      sides.indexOf(fromPort.side),
      fromPort.t ?? 0.5,
      to.x,
      to.y,
      to.w,
      to.h,
      sides.indexOf(toPort.side),
      toPort.t ?? 0.5,
    ]);
    let offset = 12;
    for (const r of obstacles) {
      buffer[offset++] = r.x;
      buffer[offset++] = r.y;
      buffer[offset++] = r.w;
      buffer[offset++] = r.h;
    }
    const values = numbers(wasm.orthogonal_route(from === to, lane, contours[from.contour] || 0, contours[to.contour] || 0));
    const points = [];
    for (let i = 0; i < values.length; i += 2) points.push({ x: values[i], y: values[i + 1] });
    return points;
  }
  function orthogonalPath(points, previous) {
    const segments = previous.reduce((n, line) => n + Math.max(0, line.length - 1), 0);
    const buffer = input(2 * points.length + 4 * segments);
    let index = 0;
    function put(p) {
      buffer[index++] = p.x;
      buffer[index++] = p.y;
    }
    for (const p of points) put(p);
    for (const line of previous)
      for (let i = 1; i < line.length; i++) {
        put(line[i - 1]);
        put(line[i]);
      }
    const size = wasm.bridged_path(points.length);
    return decode.decode(new Uint8Array(wasm.memory.buffer, wasm.path_ptr(), size));
  }
  function intersectsInterior(a, b, r) {
    return Boolean(wasm.intersects(r.x, r.y, r.w, r.h, a.x, a.y, b.x, b.y));
  }
  return { nearestPort, portPoint, routeOrthogonal, orthogonalPath, intersectsInterior };
}
