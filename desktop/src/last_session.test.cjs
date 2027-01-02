// Distinct risks that no window is needed to prove: a batch of the old server's connection log
// that is on its way during a change of server, a failure log that a late write brings back, and
// a change of server or Remove that stops part way, so that a later connection must still clear,
// a same-server move that must keep everything, but only after the new address proved itself, and a
// Remove with no server to reach.
// Electron is a small stand-in. The two servers and the data folder are real.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:http');
const Module = require('node:module');
const { mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, rmdirSync, rmSync, truncateSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const userData = mkdtempSync(join(tmpdir(), 'regular-staff-last-session-'));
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
const built = (name) => require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, name));
const { keepLastSessionFor, moveLastSession, storeNextServer } = built('last_session.js');
const { eraseThisMac } = built('device_removal.js');
const { selectFailureLog, startPowerLog, forgetConnectionLog, resumeNetLog, startNetLogForADay } = built('connection_log.js');
const failures = built('failures/report.js');
const { reporter, startWorkspace } = failures;
const { forgetServerAddress, serverAddress, serverScope, storeServerAddress } = built('server_address.js');
const { compareServer, serverLost, switchServer } = built('server_change.js');

startPowerLog();
const stored = (name) => (existsSync(join(userData, name)) ? JSON.parse(readFileSync(join(userData, name), 'utf8')) : null);

const failureLogs = () => readdirSync(userData).filter((name) => name.startsWith('failures-'));
const until = async (ready) => {
  for (const end = performance.now() + 5_000; !ready(); ) {
    assert.ok(performance.now() < end, 'the expected files did not appear');
    await new Promise(setImmediate);
  }
};

test('a failed network recording cannot block startup or leave the menu checked', async (t) => {
  const state = 'net-log.json';
  const logs = join(userData, 'logs');
  t.mock.method(electron.app, 'getPath', name => name === 'logs' ? logs : userData);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const startLogging = t.mock.fn(async () => {
    electron.netLog.currentlyLogging = true;
    throw new Error('net::ERR_INSUFFICIENT_RESOURCES');
  });
  electron.netLog = {
    currentlyLogging: false, startLogging,
    async stopLogging() {
      this.currentlyLogging = false;
      throw new Error('net::ERR_UNEXPECTED');
    },
  };
  t.after(() => { electron.netLog = {}; });
  const report = t.mock.method(console, 'error', () => {});
  built('stored_json.js').writeJson(state, { until: Date.now() + 60_000 });
  await resumeNetLog(() => {});
  assert.equal(stored(state)?.until, undefined);
  assert.ok(report.mock.calls.some(call => call.arguments[1]?.message === 'net::ERR_INSUFFICIENT_RESOURCES'));
  assert.equal(electron.netLog.currentlyLogging, false);
  const redraw = t.mock.fn(() => assert.equal(electron.netLog.currentlyLogging, false));
  await startNetLogForADay(redraw);
  assert.equal(startLogging.mock.callCount(), 2);
  assert.equal(stored(state)?.until, undefined);
  assert.equal(redraw.mock.callCount(), 1);

  const trace = join(logs, state);
  electron.netLog.startLogging = async (path, options) => {
    assert.equal(options.maxFileSize, undefined);
    writeFileSync(path, '');
    electron.netLog.currentlyLogging = true;
  };
  electron.netLog.stopLogging = async () => { electron.netLog.currentlyLogging = false; };
  await startNetLogForADay(redraw);
  assert.ok(stored(state).until > Date.now());
  t.mock.timers.tick(5_000);
  assert.equal(electron.netLog.currentlyLogging, true);
  truncateSync(trace, 100 * 1024 * 1024);
  t.mock.timers.tick(5_000);
  await new Promise(setImmediate);
  assert.equal(stored(state)?.until, undefined);
  assert.equal(redraw.mock.callCount(), 2);
});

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

  // The server moves away and the app follows. The open screens still report, into the same log.
  const [first, second] = ['http://127.0.0.1:1', 'https://moved.example'];
  storeServerAddress(first);
  selectFailureLog();
  startWorkspace(true);
  storeServerAddress(second, true);
  selectFailureLog(true);
  failures.workspace.fail('render-process-gone', 'crashed');
  await until(() => failureLogs().some((name) => name.endsWith('.json')));
  // Another server now runs at the old address. It gets a log of its own.
  storeServerAddress(first);
  selectFailureLog();
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(failureLogs(), []);
  assert.notEqual(serverScope(), first);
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

// The rule of the machines, for the app: see `server/server_link/machine.test.ts`.
test('the app follows its own server with everything, and never a foreign, stale, redirected or late answer', async () => {
  const [old, next, last] = ['https://old.example', 'https://next.example', 'https://last.example'];
  const answers = {};
  const asked = [];
  let during = () => {};
  const asks = electron.net.fetch = async (url, init) => {
    asked.push(url);
    const { origin, pathname } = new URL(url);
    assert.equal(pathname, '/api/server-link', 'nothing but the identity question goes out');
    assert.equal(init.redirect, 'error');
    const answer = answers[origin];
    if (!answer) throw new Error('away');
    during(origin);
    return Response.json(answer, { status: answer.state === 'moved' ? 503 : 200 });
  };
  const active = (move, id = 'own') => ({ server_id: id, move_number: move, server_url: null, state: 'active' });
  const moved = (move, to, id = 'own') => ({ server_id: id, move_number: move, server_url: to, state: 'moved' });
  const changes = [];
  const host = {
    sharing: () => false, updating: () => false, screensOpen: () => true, leaveScreens: async () => changes.push('left'),
    changeCounted: () => {}, changed: () => changes.push(serverAddress()), reopen: () => changes.push('reopened'),
  };
  const ask = () => { serverLost(); asked.length = 0; changes.length = 0; return compareServer(host); };

  await keepLastSessionFor(old, 'own');
  storeNextServer(old, null);
  answers[old] = active(4);
  assert.equal(await ask(), 'same');
  cleared.length = 0;

  const stays = async (why) => {
    assert.notEqual(await ask(), 'same', why);
    assert.equal(serverAddress(), old, why);
    assert.deepEqual([cleared, changes], [[], []], why);
  };
  answers[old] = moved(4, next);
  await stays('the new address is away');
  answers[next] = active(5, 'foreign');
  await stays('another server');
  answers[next] = active(4);
  await stays('the same move number');
  answers[old] = moved(4, 'http://next.example');
  await stays('an address without HTTPS');
  answers[old] = moved(4, next, 'foreign');
  await stays('a foreign server names an address');
  assert.deepEqual(asked, [`${old}/api/server-link`], 'its address is not even asked');
  answers[old] = moved(4, next);
  answers[next] = active(5);
  await keepLastSessionFor('https://chosen.example', 'own');
  during = (origin) => { if (origin === next) storeServerAddress('https://chosen.example'); };
  assert.equal(await ask(), 'away', 'the person chose another address meanwhile');
  assert.equal(serverAddress(), 'https://chosen.example');
  during = () => {};
  storeServerAddress(old);
  moveLastSession(old);

  // Two moves while this Mac was off. The screens keep the name of what they saved.
  const scope = serverScope();
  answers[next] = moved(5, last);
  answers[last] = active(6);
  assert.equal(await ask(), 'same');
  assert.deepEqual([serverAddress(), serverScope()], [last, scope]);
  assert.deepEqual([cleared, changes], [[], [last]], 'the screens stay open, and nothing is cleared');
  assert.deepEqual(stored('last_session.json'), { server: last, id: 'own', move: 6, hash: '' });
  assert.deepEqual(stored('server.json'), { address: last, scope });

  // The server there answers only a newer app, and names itself in the header. The app follows, and
  // the update prompt then shows. It sends no write before the update.
  storeServerAddress(old, true);
  electron.net.fetch = async (url) => {
    const { origin } = new URL(url);
    const answer = answers[origin];
    if (origin !== last) return Response.json(answer, { status: 503 });
    const header = Buffer.from(JSON.stringify(answer)).toString('base64url');
    return Response.json({ error: { message: 'Update the app.' } }, { status: 426, headers: { 'x-regular-staff-server-location': header } });
  };
  assert.equal(await ask(), 'update_needed');
  assert.deepEqual([serverAddress(), cleared], [last, []]);
  answers[last] = active(6, 'foreign');
  storeServerAddress(old, true);
  assert.equal(await ask(), 'unknown');
  assert.equal(serverAddress(), old);
  answers[last] = active(6);
  electron.net.fetch = asks;

  // Sharing and an update hold the address until they end.
  for (const work of ['sharing', 'updating']) {
    host[work] = () => true;
    await stays(work);
    host[work] = () => false;
  }

  // The app ended between the two files. It starts at the old address and follows again.
  storeServerAddress(old, true);
  assert.equal(await ask(), 'same');
  assert.deepEqual([serverAddress(), cleared], [last, []]);

  // A restored older copy, which this Mac left behind long ago.
  storeServerAddress(old, true);
  answers[next] = active(5);
  await stays('an older copy than this Mac has seen');

  // The person types an address that a server left. The app names the new one, and does not go.
  electron.net.fetch = async (url) => Response.json(answers[new URL(url).origin], { status: 503 });
  answers[next] = moved(5, last);
  answers[last] = undefined;
  assert.match((await switchServer(old, host)).problem, /moved to https:\/\/next\.example, but it does not answer/);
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

test('overflow during a send keeps every unsent power event, including an identical neighbor', async (t) => {
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() + 60_000 });
  forgetConnectionLog();
  storeServerAddress('https://test.invalid');
  const held = Promise.withResolvers();
  const batches = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    batches.push(JSON.parse(options.body).events);
    return batches.length === 1 ? held.promise : { status: 503 };
  });
  const queued = () => stored('connection-events.json');
  for (let i = 1; i <= 200; i++) {
    // Events 50 and 51 have identical values, but only 50 belongs to the batch.
    if (i !== 51) t.mock.timers.tick(1);
    powerMonitor.emit('resume');
  }
  const original = queued();
  t.mock.timers.tick(5_000);
  assert.deepEqual(batches[0], original.slice(0, 50));
  powerMonitor.emit('suspend');
  const newest = { at: Date.now(), kind: 'power', power: 'suspend' };
  assert.deepEqual(queued(), [...original.slice(1), newest]);
  held.resolve({ status: 204 });
  await new Promise(setImmediate);
  const unsent = [...original.slice(50), newest];
  assert.equal(queued().length, 151);
  assert.deepEqual(queued(), unsent);

  t.mock.timers.tick(5_000);
  await new Promise(setImmediate);
  assert.deepEqual(queued(), unsent);
  t.mock.timers.tick(30_000);
  assert.deepEqual(batches.slice(1), [unsent.slice(0, 50), unsent.slice(0, 50)]);
});
