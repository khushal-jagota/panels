const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFile, readdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const build = process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD;
const { FailureQueue } = require(join(build, 'failures/queue.js'));
const reports = require(join(build, 'failures/report.js'));
const { ConfirmedSave, refused, reportCheck } = require(join(build, 'updates/failures.js'));

async function disk(t) {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-events-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, 'failures.json');
  const read = async (predicate, discover = false) => {
    // Real time, not a count of turns: a loaded machine can take longer to write the file.
    for (const end = performance.now() + 5_000; performance.now() < end; ) {
      const name = discover ? (await readdir(dir)).find(name => /^failures-.*[.]json$/.test(name)) : null;
      const value = await readFile(name ? join(dir, name) : path, 'utf8').then(JSON.parse, () => null);
      if (value && predicate(value)) return value;
      await new Promise(setImmediate);
    }
    assert.fail('Expected queue snapshot did not reach disk');
  };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 1) });
  return { dir, path, read, tick: ms => t.mock.timers.tick(ms) };
}

// A refused failure must never take a power event with it, even across upgrades.
test('a legacy 422 preserves only failures for an hourly retry and power events still arrive', async t => {
  const { dir: folder, read, tick } = await disk(t);
  const saved = predicate => read(predicate, true);
  const powerMonitor = new (require('node:events').EventEmitter)();
  const Module = require('node:module');
  const load = Module._load;
  t.mock.method(Module, '_load', function(name, parent, ...args) {
    if (name === 'electron') return { app: { getPath: () => folder }, powerMonitor };
    if (name === './server_address') return { serverAddress: () => 'https://test.invalid', serverScope: () => 'https://test.invalid' };
    if (name === './client_identity') return {
      desktopIdentity: () => ({ device_id: 'desktop' }), desktopIdentityHeaders: () => ({}),
    };
    return load.call(this, name, parent, ...args);
  });
  const log = require(join(build, 'connection_log.js'));
  const batches = [];
  let upgraded = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!options.body) {
      assert.match(url, /connection-records\?failures=1&device_id=desktop/);
      return Response.json({ client_events: [] });
    }
    const events = JSON.parse(options.body).events;
    batches.push(events.map(e => e.kind));
    return Response.json({}, { status: upgraded || events[0].kind === 'power' ? 200 : 422 });
  });
  log.startPowerLog();
  log.selectFailureLog();
  reports.reporter()('checksum');
  await saved(v => v.entries.length === 1);
  powerMonitor.emit('suspend');
  tick(5000);
  await new Promise(setImmediate);
  tick(30_000);
  await saved(v => v.nextAttempt === Date.now() + 3600_000 && !v.entries[0].sent);
  assert.deepEqual(batches, [['power'], ['update_failed']]);
  upgraded = true;
  reports.reporter()('crash');
  tick(3599_999);
  assert.equal(batches.length, 2);
  tick(1);
  await saved(v => v.entries.length === 2 && v.entries.every(row => row.sent));
  assert.deepEqual(batches[2], ['update_failed', 'screen_open_failed']);
});

test('a repeat survives a late acknowledgment and a restart in the same minute', async t => {
  const { path, read, tick } = await disk(t);
  const stalled = Promise.withResolvers();
  const sent = [];
  const open = async () => {
    const queue = new FailureQueue(path, async body => {
      sent.push(JSON.parse(body).events[0]);
      return stalled.promise;
    }, async () => true);
    await queue.start();
    return queue;
  };
  const first = await open();
  first.report('load');
  tick(5000);
  first.report('load');
  stalled.resolve(200);
  await new Promise(setImmediate);
  tick(5000);
  await read(v => v.entries[0]?.count === 2 && v.entries[0].sent);
  first.stop();
  const next = await open();
  next.report('load');
  tick(5000);
  await read(v => v.entries[0]?.count === 3 && v.entries[0].sent);
  assert.deepEqual(sent.map(row => [row.at, row.count]), [1, 2, 3].map(n => [sent[0].at, n]));
  next.stop();
});

test('overflow and a bad middle record do not lose neighbors or forward untrusted disk text', async t => {
  const { path, read, tick } = await disk(t);
  await writeFile(path, JSON.stringify({ entries: [{ cause: 'ghp_private', at: 12, count: 1 }] }));
  const delivered = [];
  const queue = new FailureQueue(path, async body => {
    const rows = JSON.parse(body).events;
    if (rows.some(row => row.kind === 'update_interrupted')) return 422;
    delivered.push(...rows);
    return 200;
  }, async () => true);
  await queue.start();
  for (let i = 0; i < 201; i++) {
    t.mock.timers.setTime(Date.UTC(2026, 11, 1, 0, i));
    queue.report(i === 2 ? 'interrupted' : 'crash');
  }
  const snapshot = await read(v => v.entries.length === 200);
  assert.equal(snapshot.entries[0].at, Date.UTC(2026, 11, 1, 0, 1));
  for (let i = 0; i < 20 && delivered.length < 199; i++) {
    tick(5000);
    await new Promise(setImmediate);
  }
  await read(v => v.entries.length === 199 && v.entries.every(row => row.sent));
  assert.deepEqual(delivered.map(row => row.at), snapshot.entries.filter(row => row.cause === 'crash').map(row => row.at));
  queue.stop();
});

test('an offline check or incomplete reply never establishes a failed update', async () => {
  const causes = [];
  const report = reason => causes.push(reason);
  reportCheck(new Error('offline sk-ant-private'), report);
  const broken = new ReadableStream({ start(controller) { controller.error(new Error('lost')); } });
  refused(new Response(broken, { status: 500 }), 'check', report);
  await new Promise(setImmediate);
  assert.deepEqual(causes, []);
  refused(new Response('ghp_private', { status: 500 }), 'download', report);
  await new Promise(setImmediate);
  assert.deepEqual(causes, ['download']);
});

test('only an explicit save failure from the open page reports edits', async () => {
  const save = new ConfirmedSave();
  const causes = [];
  const report = cause => causes.push(cause);
  for (const mac of [false, true]) {
    let open = true;
    const pending = Promise.withResolvers();
    const work = save.protect(() => pending.promise, report, mac, () => open);
    open = false;
    pending.resolve(false);
    assert.equal(await work, false);
  }
  const pending = Promise.withResolvers();
  const work = save.protect(() => pending.promise, report, false, () => true);
  save.quit();
  pending.resolve(false);
  assert.equal(await work, false);
  assert.equal(await save.protect(async () => undefined, report, true, () => true), false);
  assert.deepEqual(causes, [], 'window close, server-only quit and a missing reply are silent');
  assert.equal(await save.protect(async () => false, report, true, () => true), false);
  assert.deepEqual(causes, ['edits']);
});

test('quit cuts off a confirmed Mac save once, never a canceled or completed one', async t => {
  const { path, read, tick } = await disk(t);
  const sent = [];
  const open = () => new FailureQueue(path, async body => {
    sent.push(...JSON.parse(body).events);
    return 200;
  }, async () => true);
  const first = open();
  const save = new ConfirmedSave();
  const causes = [];
  const report = value => { causes.push(value); first.noteQuit(); };
  save.quit();
  await save.protect(async () => true, report, true, () => true);
  save.quit();
  const pending = Promise.withResolvers();
  const work = save.protect(() => pending.promise, report, true, () => true);
  save.quit();
  save.quit();
  pending.resolve(false);
  await work;
  assert.deepEqual(causes, ['interrupted']);
  const second = open();
  await second.start();
  await read(v => v.entries[0]?.cause === 'interrupted');
  second.stop();
  const third = open();
  await third.start();
  tick(5000);
  await read(v => v.entries[0]?.sent);
  assert.deepEqual(sent.map(e => [e.kind, e.count]), [['update_interrupted', 1]]);
  third.stop();
});

test('a stalled save refuses the update and reports the edit failure once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const save = new ConfirmedSave();
  const causes = [];
  const stalled = Promise.withResolvers();
  const result = save.protect(() => stalled.promise, cause => causes.push(cause), true, () => true);
  t.mock.timers.tick(10_000);
  assert.equal(await result, false);
  stalled.resolve(true);
  assert.deepEqual(causes, ['edits']);
});
