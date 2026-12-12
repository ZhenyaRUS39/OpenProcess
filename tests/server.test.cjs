const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const exe = process.env.OPENPROCESS_TEST_EXE || path.resolve(__dirname, '..', 'OpenProcess.exe');
const project = {
  version: 1,
  name: 'Тестовый проект',
  datasets: [],
  links: [],
  processes: [{ id: 'p', name: 'Процесс', nodes: [], edges: [], sections: [], notes: [] }],
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bind = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
async function tempData(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'openprocess-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return folder;
}
async function launch(folder, settings = {}, savedPort = null) {
  assert.ok(await fs.stat(exe).catch(() => null), 'OpenProcess executable must be built');
  const reserve = http.createServer();
  const port = savedPort || await bind(reserve);
  if (reserve.listening) await new Promise((resolve) => reserve.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const env = {
    ...process.env,
    OPENPROCESS_AI_URL: '',
    OPENPROCESS_AI_MODEL: '',
    OPENPROCESS_AI_KEY: '',
    ...settings,
  };
  const portArgs = savedPort ? [] : ['--port', String(port)];
  const child = spawn(exe, [...portArgs, '--data-dir', folder, '--no-browser'], {
    env,
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  const done = once(child, 'exit');
  const stop = async () => {
    child.kill();
    await done;
  };
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) assert.fail('Server exited during startup: ' + output);
    if (
      await fetch(base + '/api/status').then(
        (r) => r.ok,
        () => false,
      )
    )
      return { base, stop };
    await pause(75);
  }
  await stop();
  assert.fail('Server failed to accept requests: ' + output);
}
function api(base, route, body, method = 'POST', headers = {}) {
  return fetch(base + '/api/' + route, {
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('MCP lifecycle, saved startup port, LAN access and token boundaries', async t => {
  const folder = await tempData(t);
  let app = await launch(folder);
  const rpc = (method, params, token, id = 1, extra = {}, base = app.base) => fetch(base + '/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
    body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }),
  });
  try {
    const current = Number(new URL(app.base).port);
    const reserved = http.createServer();
    const nextPort = await bind(reserved);
    const init = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name:'agent',version:'1'} };
    const settings = await fetch(app.base + '/api/network-settings');
    assert.equal(settings.status, 200);
    assert.equal((await settings.json()).mcpEnabled, false);
    assert.equal((await rpc('initialize',init)).status,404);
    assert.equal((await api(app.base,'network-settings',{port:65536,mcpEnabled:true},'PUT')).status,422);
    const occupied = await api(app.base,'network-settings',{port:nextPort,mcpEnabled:true},'PUT');
    await new Promise(resolve => reserved.close(resolve));
    assert.equal(occupied.status,409);
    const enabled = await api(app.base,'network-settings',{port:nextPort,mcpEnabled:true},'PUT');
    assert.equal(enabled.status,200);
    const { token } = await enabled.json();
    assert.ok(token?.length >= 32);
    assert.ok(!(await (await fetch(app.base+'/api/network-settings')).text()).includes(token));
    assert.equal((await rpc('initialize',init)).status,401);
    assert.equal((await rpc('initialize',init,token,1,{Origin:'https://elsewhere.example'})).status,403);
    assert.equal((await (await rpc('initialize',init,token)).json()).result.protocolVersion,init.protocolVersion);
    assert.equal((await rpc('notifications/initialized',{},token,null)).status,202);
    assert.equal((await rpc('ping',{},token,1,{'MCP-Protocol-Version':'invalid'})).status,400);
    const ls = await (await rpc('tools/list',{},token)).json();
    assert.ok(ls.result.tools.some(tool=>tool.name==='trace_data'));
    const sample = require('../examples/construction-finance.json');
    assert.equal((await api(app.base,'project',{project:sample,revision:0},'PUT')).status,200);
    const call = async (name,args) => (await (await rpc('tools/call',{name,arguments:args},token)).json()).result;
    assert.equal(JSON.parse((await call('get_project',{})).content[0].text).revision,1);
    assert.equal(JSON.parse((await call('get_process',{processId:'fin-outlook'})).content[0].text).id,'fin-outlook');
    const trace = await call('trace_data',{processId:'fin-outlook',nodeId:'fin-decision',dataId:'fin-decision',direction:'upstream'});
    assert.ok(JSON.parse(trace.content[0].text).nodes.includes('fin-bank-in'));
    const diagnostics = await call('check_project',{});
    assert.ok(JSON.parse(diagnostics.content[0].text).issues.some(i=>i.kind==='implicitRule'));
    const simulation = await call('simulate',{});
    assert.equal(JSON.parse(simulation.content[0].text).steps.find(s=>s.dataId==='fin-short').after,3);
    assert.ok(ls.result.tools.some(tool=>tool.name==='save_project' && tool.annotations.readOnlyHint === false));
    const edited = structuredClone(sample);
    edited.processes[0].nodes[0].name = 'Смета проверена агентом';
    const saved = await call('save_project',{revision:1,project:edited});
    assert.deepEqual(JSON.parse(saved.content[0].text),{revision:2});
    assert.equal((await call('save_project',{revision:1,project:sample})).isError,true);
    assert.equal((await call('save_project',{revision:2,project:{}})).isError,true);
    assert.deepEqual(await (await fetch(app.base+'/api/project')).json(),{revision:2,project:edited});
    const {lanUrls} = await (await fetch(app.base+'/api/status')).json();
    if (lanUrls.length) assert.ok((await (await rpc('ping',{},token,1,{},lanUrls[0])).json()).result);
    await app.stop();
    app = await launch(folder,{},nextPort);
    assert.equal((await (await fetch(app.base+'/api/network-settings')).json()).activePort,nextPort);
    assert.equal((await rpc('ping',{},token)).status,200);
    const rotated = await (await api(app.base,'network-settings',{port:nextPort,mcpEnabled:true,rotateToken:true},'PUT')).json();
    assert.ok(rotated.token && rotated.token !== token);
    assert.equal((await rpc('ping',{},token)).status,401);
    assert.equal((await rpc('ping',{},rotated.token)).status,200);
    assert.equal((await api(app.base,'network-settings',{port:nextPort,mcpEnabled:false},'PUT')).status,200);
    assert.equal((await rpc('ping',{},token)).status,404);
  } finally { await app.stop(); }
});

test('BPMN import previews named flows, decision conditions, DI and task inputs', async (t) => {
  const app = await launch(await tempData(t));
  try {
    const fileName = 'order-approval.bpmn';
    const xml = await fs.readFile(path.resolve(__dirname, '..', 'examples', fileName), 'utf8');
    const imported = await api(app.base, 'import-bpmn', { xml, fileName, prefix: 'test-order' });
    assert.equal(imported.status, 200);
    const { project, warnings } = await imported.json();
    assert.ok(Array.isArray(warnings));
    for (const warning of warnings) t.diagnostic(warning);
    assert.equal((await api(app.base, 'validate', { project })).status, 200);
    const flow = project.processes.find(p => p.sourceId === 'Process_OrderApproval');
    assert.equal(flow.name, 'Согласование заказа');
    assert.equal(flow.nodes.length, 5);
    assert.equal(flow.edges.length, 4);
    const node = id => flow.nodes.find(n => n.sourceId === id);
    const review = node('ReviewOrder');
    assert.deepEqual([review.name, review.bpmnType, review.x, review.y], ['Проверить заказ', 'task', 259, 188]);
    assert.equal(node('OrderReceived').bpmnType, 'start');
    assert.equal(node('Decision').bpmnType, 'exclusive');
    assert.equal(node('OrderAccepted').bpmnType, 'end');
    assert.equal(node('OrderDeclined').y - node('OrderAccepted').y, 260);
    const form = project.datasets.find(d => d.name === 'Карточка заказа');
    assert.ok(form && review.inputs.includes(form.id));
    for (const [sourceId, target, name, condition] of [
      ['Approve', 'OrderAccepted', 'Согласован', "${decision == 'approved'}"],
      ['Decline', 'OrderDeclined', 'Отклонён', "${decision == 'declined'}"],
    ]) {
      const edge = flow.edges.find(e => e.sourceId === sourceId);
      assert.deepEqual([edge.from, edge.to, edge.name, edge.condition], [node('Decision').id, node(target).id, name, condition]);
    }
    const bad = await api(app.base, 'import-bpmn', { xml: '<broken', prefix: 'bad', fileName });
    assert.ok(bad.status === 400 || bad.status === 422);
    assert.ok((await bad.json()).error);
    assert.deepEqual(await (await fetch(app.base + '/api/project')).json(), { revision: 0, project: null });
  } finally { await app.stop(); }
});

test('embedded application, validation, Excel, guarded writes, concurrent revisions and recovery', async (t) => {
  const folder = await tempData(t);
  let app = await launch(folder);
  try {
    const { base } = app;
    assert.match(await (await fetch(base + '/')).text(), /OpenProcess/i);
    const web = path.resolve(__dirname, '..', 'web');
    for (const relative of await fs.readdir(web, { recursive: true })) {
      const file = path.join(web, relative);
      if (!(await fs.stat(file)).isFile()) continue;
      const response = await fetch(
        base + '/' + relative.split(path.sep).map(encodeURIComponent).join('/'),
      );
      assert.equal(response.status, 200, relative);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await fs.readFile(file), relative);
    }
    assert.deepEqual(await (await fetch(base + '/api/project')).json(), { revision: 0, project: null });
    assert.equal((await (await fetch(base + '/api/status')).json()).aiConfigured, false);
    assert.equal((await api(base, 'wiki', { project })).status, 503);
    assert.equal((await api(base, 'validate', { project })).status, 200);
    assert.equal((await api(base, 'validate', { project: {} })).status, 422);
    assert.equal((await api(base, 'project', { revision: 0, project: {} }, 'PUT')).status, 422);
    assert.equal(
      (
        await api(base, 'project', { revision: 0, project }, 'PUT', {
          Origin: 'https://foreign.invalid',
        })
      ).status,
      403,
    );
    assert.equal(
      (await api(base, 'project', { revision: 0, project }, 'PUT', { 'Content-Type': 'text/plain' }))
        .status,
      415,
    );
    assert.equal((await api(base, 'layout', { project, processId: 'p' })).status, 200);
    assert.equal((await api(base, 'layout', { project, processId: 'absent' })).status, 422);
    const excel = await api(base, 'excel', { project });
    assert.match(excel.headers.get('content-type'), /spreadsheetml/);
    assert.equal(Buffer.from(await excel.arrayBuffer()).readUInt32LE(), 0x04034b50);
    const writes = await Promise.all(
      [0, 1].map(() => api(base, 'project', { revision: 0, project }, 'PUT', { Origin: base })),
    );
    assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
    for (const response of writes) assert.equal((await response.json()).revision, 1);
    const next = { ...project, name: 'Измененный проект' };
    assert.equal((await api(base, 'project', { revision: 1, project: next }, 'PUT')).status, 200);
    await app.stop();
    app = await launch(folder);
    assert.deepEqual(await (await fetch(app.base + '/api/project')).json(), {
      revision: 2,
      project: next,
    });
    assert.equal(
      JSON.parse(await fs.readFile(path.join(folder, 'project.json.bak'), 'utf8')).revision,
      1,
    );
  } finally {
    await app.stop();
  }
});

test('AI uses configured server URL, authenticates there and returns only wiki text', async (t) => {
  let received;
  const stub = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    received = { url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(parts)) };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '# Готовая вики' } }] }));
  });
  const port = await bind(stub);
  const folder = await tempData(t);
  try {
    const app = await launch(folder, {
      OPENPROCESS_AI_URL: 'http://127.0.0.1:' + port + '/v1/chat/completions',
      OPENPROCESS_AI_MODEL: 'local',
      OPENPROCESS_AI_KEY: 'local-test-token',
    });
    try {
      const status = await (await fetch(app.base + '/api/status')).json();
      assert.equal(status.aiConfigured, true);
      assert.doesNotMatch(JSON.stringify(status), /local-test-token/);
      const reply = await api(app.base, 'wiki', {
        project: { ...project, wiki: { text: 'previous-wiki-only', generatedAt: '2026-01-01' } },
      });
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), { text: '# Готовая вики' });
      assert.equal(received.url, '/v1/chat/completions');
      assert.equal(received.auth, 'Bearer local-test-token');
      assert.equal(received.body.model, 'local');
      assert.match(JSON.stringify(received.body.messages), /Тестовый проект/);
      assert.doesNotMatch(JSON.stringify(received.body.messages), /previous-wiki-only/);
    } finally {
      await app.stop();
    }
  } finally {
    await new Promise((resolve) => stub.close(resolve));
  }
});

test('shared API settings apply immediately, keep the key private and survive restart', async (t) => {
  const folder = await tempData(t);
  const requests = [];
  const stub = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push([JSON.parse(body).model, req.headers.authorization]);
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  const port = await bind(stub);
  const url = 'http://127.0.0.1:' + port + '/v1/chat/completions';
  let app = await launch(folder);
  const save = (body, headers) => api(app.base, 'ai-settings', body, 'PUT', headers);
  const settings = () => fetch(app.base + '/api/ai-settings').then(r => r.json());
  try {
    assert.deepEqual(await settings(), { url: '', model: '', hasKey: false });
    assert.equal((await save({ url, model: 'one', key: 'test-only-key' }, { Origin: 'https://foreign.invalid' })).status, 403);
    assert.equal((await save({ url, model: 'one', key: 'test-only-key' })).status, 200);
    assert.deepEqual(await settings(), { url, model: 'one', hasKey: true });
    assert.equal((await api(app.base, 'wiki', { project })).status, 200);
    assert.deepEqual(requests.pop(), ['one', 'Bearer test-only-key']);
    assert.equal((await save({ url: 'file:///no', model: 'two' })).status, 422);
    assert.equal((await save({ url, model: 'two' })).status, 200);
    await app.stop();
    app = await launch(folder);
    assert.deepEqual(await settings(), { url, model: 'two', hasKey: true });
    assert.equal((await api(app.base, 'wiki', { project })).status, 200);
    assert.deepEqual(requests.pop(), ['two', 'Bearer test-only-key']);
    assert.equal((await save({ url: url + '/other', model: 'three' })).status, 200);
    assert.equal((await settings()).hasKey, false);
    assert.equal((await save({ url, model: 'four', key: 'temporary-key' })).status, 200);
    assert.equal((await save({ url, model: 'four', key: '' })).status, 200);
    assert.equal((await api(app.base, 'wiki', { project })).status, 200);
    assert.deepEqual(requests.pop(), ['four', undefined]);
  } finally {
    await app.stop();
    await new Promise(resolve => stub.close(resolve));
  }
});

test('the editor opens at an advertised IPv4 address assigned to this computer', async (t) => {
  const app = await launch(await tempData(t));
  try {
    const status = await (await fetch(app.base + '/api/status')).json();
    const addresses = new Set(
      Object.values(os.networkInterfaces())
        .flat()
        .filter((iface) => iface?.family === 'IPv4' && !iface.internal)
        .map((iface) => iface.address),
    );
    if (!addresses.size) {
      t.skip('No LAN IPv4 interface');
      return;
    }
    const urls = status.lanUrls.map((url) => new URL(url)).filter((url) => addresses.has(url.hostname));
    const lan = urls.find((url) => url.hostname.startsWith('192.168.')) || urls[0];
    assert.ok(lan, 'Status should advertise a local IPv4 address');
    assert.deepEqual(await (await fetch(lan.origin + '/api/ai-settings')).json(), { url: '', model: '', hasKey: false });
    assert.equal((await api(lan.origin, 'ai-settings', { url: 'https://example.org/v1/chat/completions', model: 'lan', key: 'lan-test' }, 'PUT')).status, 200);
    assert.equal((await (await fetch(app.base + '/api/ai-settings')).json()).hasKey, true);
    const response = await fetch(lan, { signal: AbortSignal.timeout(4000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /OpenProcess/i);
    t.diagnostic('HTTP 200 on ' + lan);
  } finally {
    await app.stop();
  }
});
