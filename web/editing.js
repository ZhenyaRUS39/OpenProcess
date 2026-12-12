// Keep the browser's editable copy consistent between server validations.
const without = (list, id) => list.filter((x) => x !== id);
export function attachPayload(proc, edge) {
  const from = proc.nodes.find((n) => n.id === edge.from),
    to = proc.nodes.find((n) => n.id === edge.to);
  if (from) from.outputs = [...new Set([...from.outputs, ...edge.data])];
  if (to) to.inputs = [...new Set([...to.inputs, ...edge.data])];
}
export function applyNode(project, proc, node, fields) {
  Object.assign(node, fields);
  if (node.constants) node.constants = node.constants.filter(id => node.outputs.includes(id));
  if (node.externalInputs) node.externalInputs = node.externalInputs.filter(e => node.inputs.includes(e.dataId));
  if (node.rules)
    node.rules = node.rules.filter(
      (r) => node.inputs.includes(r.input) && node.outputs.includes(r.output) && !node.constants?.includes(r.output),
    );
  for (const edge of proc.edges) {
    if (edge.from === node.id) edge.data = edge.data.filter((d) => node.outputs.includes(d));
    if (edge.to === node.id) edge.data = edge.data.filter((d) => node.inputs.includes(d));
  }
  project.links = project.links.filter((link) => {
    if (link.fromNode === node.id) {
      if (node.kind !== 'output') return false;
      link.data = link.data.filter((d) => node.outputs.includes(d));
    }
    if (link.toNode === node.id) {
      if (node.kind !== 'input') return false;
      link.data = link.data.filter((d) => node.inputs.includes(d));
    }
    return true;
  });
}
export function removeEntity(project, proc, kind, id) {
  if (kind === 'process') {
    if (project.processes.length === 1) throw new Error('В проекте нужен хотя бы один процесс.');
    project.processes = project.processes.filter((p) => p.id !== id);
    project.links = project.links.filter((l) => l.fromProcess !== id && l.toProcess !== id);
    for (const p of project.processes)
      for (const n of p.nodes) {
        if (n.childProcessId === id) delete n.childProcessId;
      }
  } else if (kind === 'dataset') {
    project.datasets = project.datasets.filter((d) => d.id !== id);
    for (const p of project.processes) {
      for (const n of p.nodes) {
        n.inputs = without(n.inputs, id);
        n.outputs = without(n.outputs, id);
        if (n.constants) n.constants = without(n.constants,id);
        if (n.externalInputs) n.externalInputs = n.externalInputs.filter(e=>e.dataId!==id);
        if (n.rules) n.rules = n.rules.filter((r) => r.input !== id && r.output !== id);
      }
      for (const e of p.edges) e.data = without(e.data, id);
    }
    for (const l of project.links) l.data = without(l.data, id);
  } else if (kind === 'link') project.links = project.links.filter((l) => l.id !== id);
  else {
    const key = { node: 'nodes', edge: 'edges', section: 'sections', note: 'notes' }[kind];
    proc[key] = proc[key].filter((x) => x.id !== id);
    if (kind === 'node') {
      proc.edges = proc.edges.filter((e) => e.from !== id && e.to !== id);
      project.links = project.links.filter((l) => l.fromNode !== id && l.toNode !== id);
    }
    if (kind === 'section') for (const n of proc.nodes) if (n.section === id) n.section = '';
  }
}
