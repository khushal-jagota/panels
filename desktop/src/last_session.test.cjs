// Distinct risks that no window is needed to prove: a batch of the old server's connection log
// that is on its way during a change of server, a failure log that a late write brings back, and
// a change of server or Remove that stops part way, so that a later connection must still clear,
// a same-server move that must keep everything, and a Remove with no server to reach.
// Electron is a small stand-in. The two servers and the data folder are real.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:http');
const Module = require('node:module');
const { mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, rmdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const userData = mkdtempSync(join(tmpdir(), 'panels-last-session-'));
const powerMonitor = new EventEmitter();
const cleared = [];
const electron = {
  app: { getPath: () => userData, getVersion: () => '0.0.0' },
  // No request can go out here.
  net: {}, netLog: {}, powerMonitor,
  session: { defaultSession: { clearCache: async () => { cleared.push('opened files'); }, clearStorageData: async (options) => { cleared.push(options); } } },
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? electron : load(name, ...rest));
const built = (name) => require(join(process.env.PANELS_DESKTOP_TEST_BUILD, name));
const { keepLastSessionFor, moveLastSession, storeNextServer } = built('last_session.js');
const { eraseThisMac } = built('device_removal.js');
const { selectFailureLog, startPowerLog } = built('connection_log.js');
const { reporter } = built('failures/report.js');
const { forgetServerAddress, serverAddress, storeServerAddress } = built('server_address.js');

const stored = (name) => (existsSync(join(userData, name)) ? JSON.parse(readFileSync(join(userData, name), 'utf8')) : null);

const failureLogs = () => readdirSync(userData).filter((name) => name.startsWith('failures-'));
const until = async (ready) => {
  for (const end = performance.now() + 5_000; !ready(); ) {
    assert.ok(performance.now() < end, 'the expected files did not appear');
    await new Promise(setImmediate);
  }
};

test('no failure log stays after a change of server or Remove, even if its last write is late', async () => {
  storeServerAddress('http://127.0.0.1:1');
  selectFailureLog();
  reporter()('crash');
  await until(() => failureLogs().some((name) => name.endsWith('.json')));
  selectFailureLog();
  assert.equal(failureLogs().length, 1, 'the same server keeps its log');

  for (const leave of [() => storeServerAddress('http://127.0.0.1:2'), forgetServerAddress]) {
    // Wait for the log to start, then leave while its next write is on the way.
    await new Promise((done) => setTimeout(done, 50));
    const report = reporter();
    report('crash');
    leave();
    selectFailureLog();
    report('memory');
    await new Promise((done) => setTimeout(done, 200));
    assert.deepEqual(failureLogs(), []);
  }
});

test('a change of server or Remove that stops part way never skips the next clean-up', async () => {
  const [first, second] = ['http://127.0.0.1:3', 'http://127.0.0.1:4'];
  // A folder in the way makes the real write of one file fail.
  const failing = async (name, act) => {
    mkdirSync(join(userData, `${name}.next`));
    try { await assert.rejects(async () => act()); } finally { rmdirSync(join(userData, `${name}.next`)); }
  };
  const ids = { [first]: 'first home', [second]: 'second home' };
  const clears = async (server) => {
    cleared.length = 0;
    await keepLastSessionFor(server, ids[server]);
    return cleared.filter((what) => what === 'opened files').length;
  };
  await keepLastSessionFor(first, ids[first]);
  storeNextServer(first, null);

  await failing('last_session.json', () => keepLastSessionFor(second, ids[second]));
  assert.equal(await clears(second), 1, 'the session file was not written');

  await failing('server.json', () => storeNextServer(second, ids[first]));
  assert.equal(serverAddress(), first);
  assert.deepEqual(stored('last_session.json'), { server: first, id: ids[first], hash: '' }, 'a restart keeps the work for the old server');
  assert.equal(await clears(first), 0);
  assert.equal(await clears(second), 1, 'the address was not stored');
  storeNextServer(second, ids[first]);

  // The app quits while the screens leave, so nothing after that runs.
  void eraseThisMac(() => new Promise(() => {}));
  assert.equal(stored('last_session.json'), null);
  assert.equal(await clears(second), 1, 'Remove stopped part way');

  storeServerAddress(second);
  cleared.length = 0;
  await eraseThisMac(async () => {});
  assert.deepEqual(cleared, ['opened files', undefined], 'Remove clears all, with no server to reach');
});

test('the connection log follows its server to a new address, and never reaches another server', async (t) => {
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  // The log also spaces its batches by the clock, so both move together.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const requests = new EventEmitter();
  const listen = async (name) => {
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const part of request) body += part;
      requests.emit(name, { events: JSON.parse(body).events, answer: () => response.writeHead(204).end() });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
  };
  const [first, second] = [await listen('first'), await listen('second')];
  startPowerLog();

  await keepLastSessionFor('http://127.0.0.1:1', null);
  storeServerAddress('http://127.0.0.1:1');
  cleared.length = 0;
  powerMonitor.emit('suspend');
  moveLastSession(first);
  storeServerAddress(first);
  assert.deepEqual(cleared, [], 'a new address for the same server clears nothing');
  assert.equal(stored('connection-events.json').length, 1);

  // The old server holds the batch while the person changes to another one.
  const batch = once(requests, 'first');
  t.mock.timers.tick(5_000);
  const [held] = await batch;
  assert.deepEqual(held.events.map(({ power }) => power), ['suspend']);
  await keepLastSessionFor(second, null);
  storeServerAddress(second);
  assert.equal(cleared.length, 2);
  assert.equal(stored('connection-events.json'), null);
  powerMonitor.emit('resume');
  held.answer();
  const next = once(requests, 'second');
  // Real time for the old answer to arrive, then the new server's own batch goes.
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => { const wait = () => (performance.now() > until ? done() : setImmediate(wait)); const until = performance.now() + 200; wait(); });
  assert.deepEqual(stored('connection-events.json').map(({ power }) => power), ['resume']);
  t.mock.timers.tick(5_000);
  const [fresh] = await next;
  assert.deepEqual(fresh.events.map(({ power }) => power), ['resume']);
  fresh.answer();
});
