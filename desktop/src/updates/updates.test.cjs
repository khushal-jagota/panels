// Compile src into a private TMPDIR folder, then set REGULAR_STAFF_DESKTOP_TEST_BUILD to that folder.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');
const { writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { desktopRelease, newestDesktopRelease } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/logic.js'));
const { windowlessInstall } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/lifecycle.js'));

test('desktop release selection ignores server releases, drafts, and prereleases regardless of listing order and checks Linux releases', async () => {
  const candidates = [
    ['mac-v0.0.9', false, false], ['release-99999', false, false],
    ['mac-v0.0.12', true, false], ['mac-v0.0.11', false, true],
    ['mac-v0.0.10', false, false], ['mac-v0.0.8', false, false],
  ].map(args => desktopRelease(...args)).filter(Boolean);
  assert.equal(newestDesktopRelease(candidates).tag, 'mac-v0.0.10');
  assert.equal(newestDesktopRelease([]), null);
  const { checkLinuxUpdates } = await import('../../../scripts/linux-release-checks.mjs');
  await checkLinuxUpdates(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates'));
});

test('a download needs ten continuous windowless minutes, reopening resets them, and quit cancels installation', () => {
  let now = 0, windows = 1, installed = 0;
  let nextId = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    schedule: (callback, delay) => { const id = ++nextId; timers.set(id, { at: now + delay, callback }); return id; },
    cancel: id => timers.delete(id),
  };
  function advance(duration) {
    now += duration;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  }
  const lifecycle = windowlessInstall(clock, () => windows, () => installed++, 600000);
  lifecycle.windowChanged();
  windows = 0;
  lifecycle.windowChanged();
  advance(600000);
  assert.equal(installed, 0, 'no installation without a verified download');
  windows = 1;
  lifecycle.windowChanged();
  lifecycle.downloaded();
  advance(600000);
  assert.equal(installed, 0, 'a visible window survives a ready update');
  windows = 0;
  lifecycle.windowChanged();
  advance(599999);
  assert.equal(installed, 0);
  windows = 1;
  lifecycle.windowChanged();
  windows = 0;
  lifecycle.windowChanged();
  advance(599999);
  assert.equal(installed, 0, 'reopening resets the full interval');
  advance(1);
  assert.equal(installed, 1);
  lifecycle.downloadPending();
  lifecycle.windowChanged();
  advance(600000);
  assert.equal(installed, 1, 'a new candidate cannot reuse previous verified readiness');
  lifecycle.downloaded();
  lifecycle.stop();
  advance(600000);
  assert.equal(installed, 1, 'quit cancels outstanding timer');
});

function testRun(options) {
  const { desktopUpdateRun } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/run.js'));
  return desktopUpdateRun({
    address: () => 'https://private-test.example',
    ...options,
    store: { save() {}, clear() {}, handled: () => null, markHandled() {}, ...options.store },
  });
}

const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(setImmediate); };

function nativeHarness(runActive, initialRelease = { version: '0.0.2', bridgeVersion: 1 }, packages, screensAsk) {
  const Module = require('node:module');
  const indexPath = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/index.js');
  const originalLoad = Module._load;
  const candidates = [];
  const requests = [];
  const prompts = [];
  /** What each app.quit() met: false lets the app close. */
  const quits = [];
  let restartCount = 0;
  let active = false;
  let confirming = false;
  let settingUp = false;
  let floor = 1;
  let release = initialRelease;
  let failFeed = false;
  let failVerification = false;
  let feedAddress = null;
  let handoff = null;
  let windows = 1;
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === indexPath) {
      if (request === 'electron') return {
        app: { quit: () => { quits.push(updater.interceptQuit()); }, getPath: () => '' },
        BrowserWindow: { getAllWindows: () => Array(windows).fill({}) },
        autoUpdater: { quitAndInstall: () => restartCount++ },
        dialog: { showMessageBox: () => new Promise(resolve => prompts.push(resolve)) },
      };
      if (request === 'node:fs/promises') return { rm: async () => {} };
      if (request === 'node:fs') return { rmSync: () => {} };
      if (request === '../bridge_version') return { DESKTOP_BRIDGE_VERSION: 1 };
      if (request === '../server_meta') return {
        fetchDesktopCompatibility: async () => ({ minimum_bridge_version: floor }),
      };
      if (request === './old_downloads') return { removeOldDownloads: async () => {} };
      if (request === './package') return {
        DesktopReleaseSource: class {
          async latest() {
            if (feedAddress) await new Promise((resolve, reject) =>
              require('node:http').get(feedAddress, answer => { answer.resume(); resolve(); }).on('error', reject));
            if (failFeed) throw new Error('Feed unavailable');
            return release;
          }
          async prepare() {
            if (failVerification) throw new Error('Invalid signature');
            candidates.push(release);
            return release;
          }
        },
        prepareNativeInstall: async (candidate) => { requests.push(candidate); await handoff; },
      };
    }
    return originalLoad.call(this, request, parent, ...rest);
  };
  let updater;
  try {
    delete require.cache[indexPath];
    const { startShellUpdates } = require(indexPath);
    updater = startShellUpdates(() => 'https://private-test.example', runActive ?? (() => active), () => confirming, () => settingUp, packages, screensAsk);
  } finally {
    Module._load = originalLoad;
  }
  return {
    updater, candidates, requests, prompts, quits,
    releases(version, bridgeVersion, fails = false) {
      release = { version, bridgeVersion };
      failVerification = fails;
    },
    feedFails: (fails) => { failFeed = fails; },
    withdraw: () => { release = null; },
    feedAt: (address) => { feedAddress = address; },
    windows: (count) => { windows = count; updater.windowChanged(); },
    handoffWaits: (promise) => { handoff = promise; },
    openConfirmation: () => { confirming = true; },
    setUp: (running) => { settingUp = running; },
    activate: () => { active = true; },
    floor: (version) => { floor = version; return updater.requireBridgeVersion(version); },
    restarts: () => restartCount,
  };
}

test('a confirmed Mac install checks again and hands macOS only the verified replacement', async () => {
  const harness = nativeHarness();
  try {
    await settle();
    assert.equal(harness.candidates[0].version, '0.0.2');
    harness.openConfirmation();
    assert.equal(harness.updater.interceptQuit(), false);
    harness.activate();
    harness.releases('0.0.3', 1, true);
    assert.equal(harness.updater.interceptQuit(), false);
    await assert.rejects(harness.updater.installForUpdate(), /could not download or verify/);
    assert.deepEqual(harness.requests, []);
    assert.equal(harness.restarts(), 0);
    assert.equal(harness.updater.interceptQuit(), false);
    harness.releases('0.0.3', 1);
    await harness.updater.installForUpdate();
    assert.strictEqual(harness.requests[0], harness.candidates[1]);
    assert.equal(harness.requests[0].version, '0.0.3');
    assert.equal(harness.restarts(), 1);
  } finally {
    harness.updater.stop();
  }
});

test('a quit whose last check fails or finds no release closes the app and installs nothing', async () => {
  for (const change of [
    (harness) => harness.feedFails(true),
    (harness) => harness.releases('0.0.3', 1, true),
    (harness) => harness.withdraw(),
  ]) {
    const harness = nativeHarness();
    try {
      await settle();
      change(harness);
      assert.equal(harness.updater.interceptQuit(), true, 'a ready update is checked again first');
      assert.equal(harness.updater.interceptQuit(), true, 'a second press waits for the same check');
      await settle();
      assert.deepEqual(harness.quits, [false]);
      assert.deepEqual(harness.requests, []);
    } finally {
      harness.updater.stop();
    }
  }
});

test('a quit waits 15 seconds for a server that never answers, and never cuts a handoff to macOS', async (t) => {
  let answer;
  const asked = new Promise(resolve => { answer = resolve; });
  const server = require('node:http').createServer((request, response) => answer(response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const silent = nativeHarness();
  t.after(() => silent.updater.stop());
  await settle();
  silent.feedAt(`http://127.0.0.1:${server.address().port}/`);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(silent.updater.interceptQuit(), true);
  const response = await asked;
  t.mock.timers.tick(14_999);
  assert.equal(silent.updater.interceptQuit(), true, 'a second press does not start the time again');
  assert.deepEqual(silent.quits, []);
  t.mock.timers.tick(1);
  assert.deepEqual(silent.quits, [false]);
  // The answer comes while the app closes.
  response.end();
  while (!silent.updater.available()) await new Promise(setImmediate);
  assert.deepEqual(silent.requests, []);
  assert.deepEqual(silent.quits, [false]);

  const staging = nativeHarness();
  t.after(() => staging.updater.stop());
  await settle();
  let staged;
  staging.handoffWaits(new Promise(resolve => { staged = resolve; }));
  assert.equal(staging.updater.interceptQuit(), true);
  await settle();
  assert.equal(staging.requests.length, 1);
  t.mock.timers.tick(60_000);
  assert.deepEqual(staging.quits, []);
  staged();
  await settle();
  assert.deepEqual(staging.quits, [false]);
});

// An update is ready, no window is open, and the ten minutes pass while `held` keeps one step waiting.
async function backgroundInstall(t, held) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const harness = nativeHarness();
  t.after(() => harness.updater.stop());
  await settle();
  const gate = Promise.withResolvers();
  const step = Promise.withResolvers();
  if (held === 'check') {
    const feed = require('node:http').createServer((_request, response) => { step.resolve(); void gate.promise.then(() => response.end()); });
    await new Promise(resolve => feed.listen(0, '127.0.0.1', resolve));
    t.after(() => { feed.closeAllConnections(); feed.close(); });
    harness.feedAt(`http://127.0.0.1:${feed.address().port}/`);
  } else {
    harness.handoffWaits(gate.promise);
    step.resolve();
  }
  harness.windows(0);
  t.mock.timers.tick(10 * 60 * 1000);
  await step.promise;
  await settle();
  harness.windows(1);
  gate.resolve();
  if (held === 'check') harness.feedAt(null);
  // The HTTP answer needs real turns of the event loop.
  for (let turn = 0; turn < 200; turn++) await new Promise(setImmediate);
  assert.deepEqual(harness.quits, [], 'the open window stays');
  return { harness, wait: async minutes => { t.mock.timers.tick(minutes * 60 * 1000); await settle(); } };
}

test('a window that opens during the background check stays, and the update waits for ten new minutes without one', async t => {
  const { harness, wait } = await backgroundInstall(t, 'check');
  assert.deepEqual(harness.requests, []);
  await wait(30);
  assert.deepEqual(harness.quits, []);
  harness.windows(0);
  await wait(9);
  assert.deepEqual(harness.quits, []);
  await wait(1);
  assert.equal(harness.requests.length, 1);
  assert.deepEqual(harness.quits, [false]);
});

test('a window that opens while macOS prepares the file stays, and every later install still works', async t => {
  await t.test('a later quit', async t => {
    const { harness } = await backgroundInstall(t, 'handoff');
    assert.equal(harness.updater.interceptQuit(), true);
    await settle();
    assert.equal(harness.requests.length, 1, 'macOS keeps the copy that it holds');
    assert.deepEqual(harness.quits, [false]);
  });
  await t.test('a later background install', async t => {
    const { harness, wait } = await backgroundInstall(t, 'handoff');
    harness.windows(0);
    await wait(9);
    assert.deepEqual(harness.quits, []);
    await wait(1);
    assert.equal(harness.requests.length, 1);
    assert.deepEqual(harness.quits, [false]);
  });
  await t.test('an update that a person asks for', async t => {
    const { harness } = await backgroundInstall(t, 'handoff');
    harness.activate();
    const versions = [];
    assert.equal(await harness.updater.installForUpdate(1, version => versions.push(version)), true);
    assert.deepEqual(versions, ['0.0.2']);
    assert.equal(harness.requests.length, 1);
    assert.equal(harness.restarts(), 1);
  });
  await t.test('a newer release replaces the copy that macOS holds', async t => {
    const { harness } = await backgroundInstall(t, 'handoff');
    harness.releases('0.0.3', 1);
    assert.equal(harness.updater.interceptQuit(), true);
    await settle();
    assert.deepEqual(harness.requests.map(({ version }) => version), ['0.0.2', '0.0.3']);
    assert.deepEqual(harness.quits, [false]);
  });
});

test('a quit while a background install runs still installs with a window open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const harness = nativeHarness();
  t.after(() => harness.updater.stop());
  await settle();
  const gate = Promise.withResolvers();
  harness.handoffWaits(gate.promise);
  harness.windows(0);
  t.mock.timers.tick(10 * 60 * 1000);
  await settle();
  harness.windows(1);
  assert.equal(harness.updater.interceptQuit(), true);
  gate.resolve();
  await settle();
  assert.deepEqual(harness.quits, [false]);
  assert.equal(harness.requests.length, 1);
});

test('the start deletes only the download folders that an earlier run left', async () => {
  const { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
  const { removeOldDownloads } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/old_downloads.js'));
  const folder = mkdtempSync(join(require('node:os').tmpdir(), 'panels-old-downloads-'));
  try {
    for (const name of ['desktop-update-a1B2c3', 'screens']) {
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, 'update.zip'), 'fictional');
    }
    writeFileSync(join(folder, 'desktop-update-notes.json'), '{}');
    await removeOldDownloads(folder);
    assert.deepEqual(readdirSync(folder).sort(), ['desktop-update-notes.json', 'screens']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('setup or sharing on this Mac holds every restart until it ends', async () => {
  const harness = nativeHarness();
  try {
    await settle();
    harness.setUp(true);
    assert.equal(harness.updater.interceptQuit(), false, 'a quit installs nothing');
    assert.equal(await harness.floor(2), false);
    assert.equal(harness.prompts.length, 0, 'no prompt offers a restart');
    harness.activate();
    await assert.rejects(harness.updater.installForUpdate(), /Setup is still running/);
    assert.deepEqual(harness.requests, []);
    assert.equal(harness.restarts(), 0);
    harness.setUp(false);
    harness.releases('0.0.3', 2);
    await harness.updater.installForUpdate();
    assert.equal(harness.restarts(), 1);
  } finally {
    harness.updater.stop();
  }
});

test('neither a compatibility prompt nor the page of the screens installs a candidate below the current bridge floor', async t => {
  await t.test('the question waits for the first page, comes after the limit, and stays away from the page of the screens', async t => {
    const { screensAskForNewerApp } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'screens/observer.js'));
    const { FIRST_PAGE_LIMIT_MS } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'screens/configuration.js'));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const start = async () => {
      const first = { starting: true, loading: true, url: '', marks: {} };
      const contents = { isLoadingMainFrame: () => first.loading, getURL: () => first.url,
        executeJavaScript: async code => Function('document', `return ${code}`)({ documentElement: { dataset: first.marks } }) };
      const harness = nativeHarness(undefined, undefined, undefined, () => screensAskForNewerApp(() => contents, () => first.starting));
      t.after(() => harness.updater.stop());
      await settle();
      await harness.floor(2);
      await settle();
      return { ...harness, first };
    };
    const pass = async ms => { t.mock.timers.tick(ms); await settle(); };

    const never = await start();
    await pass(FIRST_PAGE_LIMIT_MS - 1);
    assert.equal(never.prompts.length, 0, 'the window still loads');
    await pass(1);
    assert.equal(never.prompts.length, 1, 'the window never loads');

    // Setup, the address page and a recovery page cannot ask, and neither can the screens of an older home.
    for (const [url, asks, questions] of [['regularstaff://app/#/review', 'true', 0], ['regularstaff://app/#/review', undefined, 1],
      ['regularstaff://setup/', undefined, 1], ['regularstaff://recovery/', undefined, 1]]) {
      const opened = await start();
      Object.assign(opened.first, { starting: false, url });
      await pass(100);
      assert.equal(opened.prompts.length, 0, 'the page still loads');
      opened.first.loading = false;
      if (url.startsWith('regularstaff://app/')) {
        await pass(5_000);
        assert.equal(opened.prompts.length, 0, 'the document is there, and its code still loads');
        opened.first.marks = asks ? { asksForNewerApp: asks } : { panelsReady: 'true' };
      }
      await pass(100);
      assert.equal(opened.prompts.length, questions, url);
    }

    const accepted = await start();
    await accepted.floor(1);
    await pass(FIRST_PAGE_LIMIT_MS);
    assert.equal(accepted.prompts.length, 0, 'the home accepts this app again');
  });

  const page = nativeHarness(undefined, undefined, undefined, async () => true);
  try {
    await settle();
    assert.equal(await page.floor(2), false);
    await settle();
    assert.equal(page.prompts.length, 0, 'the page of the screens asks alone');
    assert.equal(await page.updater.installForHome(), 'No newer app is ready yet.');
    page.releases('0.0.3', 2, true);
    assert.match(await page.updater.installForHome(), /could not download or verify/);
    page.setUp(true);
    assert.match(await page.updater.installForHome(), /Setup is still running/);
    page.setUp(false);
    page.withdraw();
    assert.equal(await page.updater.installForHome(), 'No newer app is ready yet.');
    assert.equal(page.restarts(), 0);
    page.releases('0.0.3', 2);
    assert.equal(await page.updater.installForHome(), null);
    assert.deepEqual(page.requests.map(candidate => candidate.version), ['0.0.3']);
    assert.equal(page.restarts(), 1);
  } finally { page.updater.stop(); }

  const harness = nativeHarness();
  try {
    await settle();
    assert.equal(await harness.floor(2), false);
    assert.equal(harness.prompts.length, 1);
    harness.releases('0.0.3', 2);
    harness.prompts[0]({ response: 0 }); // Try Again
    await settle();
    assert.equal(harness.prompts.length, 2);
    assert.deepEqual(harness.requests, []);
    harness.prompts[1]({ response: 0 }); // Restart Regular Staff
    await settle();
    assert.deepEqual(harness.requests.map(candidate => candidate.version), ['0.0.3']);
    assert.equal(harness.restarts(), 1);
  } finally {
    harness.updater.stop();
  }
});

test('one confirmed run waits for its server and selected machine, including across screen reload', async () => {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const target = { machine_id: 'desk', name: 'Desk', changed: true, state: 'available', target_build_id: 'new' };
  const from = { available: { app_sha: 'new-server' }, app_sha: 'old-server', allowed_actions: ['update'], available_machines: [target] };
  const receipt = { attempt_id: 'selected', from_sha: 'old-server', deadline_at: null, state: 'preparing', to_sha: 'new-server' };
  const machine = { ...target, attempt_id: 'selected', state: 'updating', build_id: 'old' };
  let status = from;
  let installs = 0;
  const retriedMachines = [];
  const polls = [];
  const run = testRun({
    server: () => ({
      status: async () => status,
      install: async (offer) => {
        assert.strictEqual(offer, from);
        status = { ...from, attempt: receipt, writes_admitted: false };
        throw new UpdateConnectionError('The accepted reply was lost.');
      },
      retryMachine: async (row) => {
        retriedMachines.push(row);
        status = { ...status, machines: [machine] };
      },
    }),
    checkMac: async () => true,
    installMac: async () => { installs++; return true; },
    changed: () => {},
    delay: () => new Promise(resolve => polls.push(resolve)),
  });
  async function nextPoll() { polls.shift()(); await settle(); }
  await run.loadOffer();
  assert.equal(run.view().phase, 'offer');
  run.confirm();
  await settle();
  assert.equal(run.view().step, 'server');
  status = {
    ...status, writes_admitted: true, app_sha: 'new-server',
    attempt: { ...receipt, state: 'done' },
    machines: [{ ...machine, attempt_id: 'other', state: 'current', build_id: 'new' }],
  };
  await nextPoll();
  assert.equal(run.view().step, 'machines');
  assert.equal(installs, 0, 'another attempt cannot satisfy the selected machine');
  await run.loadOffer(); // A new document asks for its initial state again.
  assert.equal(run.view().step, 'machines');
  const failed = { ...machine, state: 'failed', can_retry: true };
  status = { ...status, machines: [failed] };
  await nextPoll();
  assert.equal(run.view().phase, 'failed');
  assert.equal(installs, 0);
  run.retry();
  await settle();
  assert.deepEqual(retriedMachines, [failed]);
  status = { ...status, machines: [{ ...machine, state: 'current', build_id: 'new' }] };
  await nextPoll();
  assert.equal(installs, 1);
  run.stop();
});

test('initial checks require success for no update and confirmation for a recovered Mac offer', async () => {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  let server = { status: async () => ({ state: 'check_unavailable', available: null }) };
  let checkMac = async () => false;
  let installs = 0;
  const run = testRun({
    server: () => server, checkMac: () => checkMac(), changed: () => {},
    installMac: async () => { installs++; return true; },
  });
  await run.loadOffer();
  assert.equal(run.view().phase, 'check_issue');
  assert.match(run.view().detail, /server could not check/i);
  assert.equal(run.view().retry, false);

  server = { status: async () => { throw new UpdateConnectionError(); } };
  await run.loadOffer();
  assert.match(run.view().detail, /reach.*server/i);

  // An absent Linux release means no offer.
  const Module = require('node:module');
  const load = Module._load;
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/linux_package.js');
  let feedChecks = 0;
  try {
    Module._load = function(request, parent, ...args) {
      if (parent?.filename === path) {
        if (request === './feed') return { releaseFeed() { feedChecks++; return null; } };
        if (request === 'electron') return {};
      }
      return load.call(this, request, parent, ...args);
    };
    const source = require(path).linuxPackage().source();
    checkMac = async () => (await source.latest()) !== null;
    server = null;
    await run.loadOffer();
    assert.equal(run.view().phase, 'unavailable');
    assert.equal(feedChecks, 1);
    await assert.rejects(source.prepare(), /no verified update/);
  } finally {
    Module._load = load;
    delete require.cache[path];
    delete require.cache[join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/linux_versions.js')];
  }
  checkMac = async () => false;
  server = { status: async () => ({ state: 'up_to_date', available: null }) };
  await run.loadOffer();
  assert.equal(run.view().phase, 'unavailable');

  checkMac = async () => { throw new Error('Feed unavailable'); };
  await run.loadOffer();
  assert.equal(run.view().phase, 'check_issue');
  checkMac = async () => true;
  await run.retry();
  assert.equal(run.view().phase, 'offer');
  assert.equal(installs, 0);
  run.confirm();
  assert.equal(installs, 1);
  run.stop();
});

test('a stalled Mac lookup leaves the server offer usable and cannot change the next offer', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const serverOffer = { available: { app_sha: 'next' }, app_sha: 'old', allowed_actions: ['update'] };
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  let feedSignal;
  let lookup = signal => { feedSignal = signal; return stalled; };
  const run = testRun({
    server: () => ({ status: async () => serverOffer }),
    checkMac: signal => lookup(signal),
    changed: () => {},
  });

  const openedAt = Date.now();
  t.mock.timers.tick(2_000); // The page spent two seconds opening before it requested the offer.
  const opening = run.loadOffer(openedAt);
  await settle();
  t.mock.timers.tick(3_999);
  assert.equal(feedSignal.aborted, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(feedSignal.aborted, true);
  assert.equal(run.view().phase, 'offer');
  await opening;
  assert.equal(run.view().withServer, true);
  assert.equal(run.view().mac, 'check_failed');
  assert.equal(run.view().warning, 'The Mac app could not check for updates.');

  run.dismiss();
  lookup = async () => false;
  await run.loadOffer();
  release(true);
  await settle();
  assert.equal(run.view().mac, 'current');
  assert.equal(run.view().warning, null);
  run.stop();
});

test('a Mac-only offer confirms and retries without a server write, and an update with a password waits for a press here', async t => {
  let installs = 0;
  const run = testRun({
    server: () => ({
      status: async () => ({ state: 'check_unavailable', available: null, allowed_actions: [] }),
      install: async () => assert.fail('Mac-only updates do not start a server attempt'),
    }),
    checkMac: async () => true,
    installMac: async () => {
      if (++installs === 1) throw new Error('Invalid signature');
      return true;
    },
    changed: () => {},
  });
  await run.loadOffer();
  assert.equal(run.view().withServer, false);
  assert.match(run.view().warning, /server could not check/i);
  run.confirm();
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().retry, true);
  run.retry();
  await settle();
  assert.equal(run.view().step, 'mac');
  assert.equal(installs, 2);
  run.stop();

  // The app inside the package under the old ID offers its own move. macOS asks for a password there,
  // so only a press on this Mac may start it: no quit, no time without a window and no press on another device.
  const Module = require('node:module');
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/enclosed_package.js');
  const originalLoad = Module._load;
  const relaunches = [], program = process.execPath;
  let move;
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === path && request === 'electron') return { app: {
      getVersion: () => '0.0.2', getPath: () => require('node:os').tmpdir(),
      relaunch: options => relaunches.push(options), quit() {},
    } };
    return originalLoad.call(this, request, parent, ...rest);
  };
  try { move = require(path).enclosedPackage(); } finally { Module._load = originalLoad; }
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const harness = nativeHarness(undefined, undefined, move);
  const enclosed = testRun({
    server: () => null, needs: move.needs, changed: () => {},
    checkMac: signal => harness.updater.checkForOffer(signal),
    installMac: (...args) => harness.updater.installForUpdate(...args),
  });
  try {
    process.execPath = '/Applications/Regular Staff.app/Contents/Helpers/Regular Staff.app/Contents/MacOS/Regular Staff';
    assert.equal(await harness.updater.installForUpdate(), false, 'the first check ended, and nobody pressed Update');
    harness.windows(0);
    for (let turn = 0; turn < 3; turn++) {
      t.mock.timers.tick(10 * 60_000);
      await settle();
    }
    assert.deepEqual(harness.quits, []);
    assert.equal(harness.updater.interceptQuit(), false);
    assert.equal(await enclosed.adopt(serverFinished(), () => assert.fail('a press on another device must not ask here')), 'ignored');
    assert.deepEqual(relaunches, []);
    await enclosed.loadOffer();
    assert.equal(enclosed.view().phase, 'offer');
    assert.match(enclosed.view().warning, /needs an administrator password/);
    harness.activate();
    enclosed.confirm();
    while (!relaunches.length) await settle();
    assert.deepEqual(relaunches, [{ execPath: '/usr/bin/open', args: ['/Applications/Regular Staff.app', '--args', '--ask-again'] }]);
  } finally {
    process.execPath = program;
    enclosed.stop();
    harness.updater.stop();
  }
});

test('Try again from the card confirms on the update page and retries only the failed attempt', async () => {
  const failed = { attempt_id: 'failed', from_sha: 'old', to_sha: 'next', state: 'failed', deadline_at: null };
  const replacement = { ...failed, attempt_id: 'replacement', state: 'done' };
  let status = { state: 'failed', app_sha: 'old', writes_admitted: true, allowed_actions: ['retry'], available: null, attempt: failed, machines: [] };
  const retried = [];
  let installs = 0;
  const run = testRun({
    server: () => ({
      status: async () => status,
      install: async () => assert.fail('a retry does not install a new offer'),
      retry: async prior => {
        retried.push(prior.attempt_id);
        status = { ...status, state: 'up_to_date', app_sha: 'next', allowed_actions: [], attempt: replacement };
        return replacement;
      },
    }),
    checkMac: async () => false,
    installMac: async () => { installs++; return false; },
    changed: () => {},
  });
  await run.loadOffer();
  assert.equal(run.view().phase, 'offer');
  assert.equal(run.view().withServer, true);
  assert.equal(run.view().serverRetry, true);
  assert.deepEqual(retried, [], 'opening the page sends nothing');
  run.confirm();
  await settle();
  assert.deepEqual(retried, ['failed']);
  assert.equal(run.view().phase, 'done');
  assert.equal(installs, 1);
  run.stop();
});

test('Update selects the Mac part from a fresh feed check and keeps the server update independent', async (t) => {
  const offer = { available: { app_sha: 'next' }, app_sha: 'old', allowed_actions: ['update'] };
  const receipt = { attempt_id: 'accepted', from_sha: 'old', deadline_at: null, state: 'done', to_sha: 'next' };
  for (const [mac, name] of [
    ['available', 'one Update includes a Mac release published after the last check'],
    ['late', 'the final Mac check includes a release after confirmation'],
    ['current', 'one Update finishes with the server when the Mac app is current'],
    ['check_failed', 'a feed failure allows the server update and retries only the Mac'],
  ]) {
    await t.test(name, async () => {
      let run;
      const harness = nativeHarness(() => run?.current() ?? false, null);
      let status = offer;
      let serverInstalls = 0;
      let statusReads = 0;
      run = testRun({
        server: () => ({
          status: async () => { statusReads++; return status; },
          install: async () => {
            serverInstalls++;
            status = { app_sha: 'next', writes_admitted: true, attempt: receipt, machines: [] };
            return receipt;
          },
        }),
        checkMac: harness.updater.checkForOffer,
        installMac: harness.updater.installForUpdate,
        changed: () => {},
      });
      try {
        await settle();
        harness.openConfirmation();
        assert.equal(harness.updater.available(), false);
        if (mac === 'available') harness.releases('0.0.3', 1);
        if (mac === 'check_failed') harness.feedFails(true);
        await run.loadOffer();
        const warning = mac === 'check_failed' ? 'The Mac app could not check for updates.' : null;
        assert.deepEqual(run.view(), { phase: 'offer', status: offer, withServer: true, mac: mac === 'late' ? 'current' : mac, warning, serverRetry: false });
        assert.equal(serverInstalls, 0);
        run.confirm();
        if (mac === 'late') harness.releases('0.0.3', 1);
        await settle();
        assert.equal(serverInstalls, 1);
        if (mac === 'check_failed') {
          assert.equal(run.view().phase, 'failed');
          assert.match(run.view().detail, /could not download or verify/);
          assert.equal(run.view().retry, true);
          assert.equal(harness.restarts(), 0);
          assert.equal(run.view().status, status);
          const readsAfterServer = statusReads;
          harness.feedFails(false);
          harness.releases('0.0.3', 1);
          run.retry();
          await settle();
          assert.equal(serverInstalls, 1);
          assert.equal(statusReads, readsAfterServer);
        }
        if (mac === 'current') {
          assert.equal(run.view().phase, 'done');
          assert.equal(run.result().attemptId, receipt.attempt_id);
          assert.ok(Number.isFinite(run.result().completedAt));
          assert.equal(harness.restarts(), 0);
        } else {
          assert.deepEqual(harness.requests.map(candidate => candidate.version), ['0.0.3']);
          assert.equal(harness.restarts(), 1);
        }
      } finally {
        run.stop();
        harness.updater.stop();
      }
    });
  }
});

// Use the real atomic files with a fictional Electron userData folder.
function diskStore(t) {
  const { mkdtempSync, rmSync } = require('node:fs');
  const folder = mkdtempSync(join(require('node:os').tmpdir(), 'confirmed-update-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const Module = require('node:module');
  const load = Module._load;
  const build = process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD;
  const json = join(build, 'stored_json.js');
  const store = join(build, 'updates/store.js');
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === json && request === 'electron') return { app: { getPath: () => folder } };
    return load.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[json];
    delete require.cache[store];
    const { updateStore, forgetOtherUpdates } = require(store);
    return { ...updateStore, forgetOtherUpdates, folder };
  } finally {
    Module._load = load;
  }
}

const home = 'https://fictional.example';
function savedRun() {
  return {
    version: 1, savedAt: Date.now(), address: home, retryStep: null, step: 'server', macTarget: null, failure: null,
    server: { from: 'old', to: 'next', priorAttempt: 'prior', receipt: 'receipt',
      deadline: null, machines: [{ machine_id: 'desk', target_build_id: 'new' }], minimumBridge: 3 },
  };
}

// Drive the real startup decision and controller with a window that emits only the events under test.
function firstLaunch(t, record) {
  const { EventEmitter } = require('node:events');
  const { openFirstWindow, showWhenReady } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'window_activation.js'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const run = testRun({
    address: () => home,
    store: { load: () => record },
    server: () => ({ status: () => { events.push('resume'); return new Promise(() => {}); } }),
  });
  run.restore('0.0.1');
  const window = new EventEmitter();
  window.show = () => events.push('show');
  const workspace = Promise.withResolvers();
  let ready;
  const page = { waiting: false };
  const launch = openFirstWindow(run, (url, resume) => {
    events.push(url);
    ready = showWhenReady(window, false, resume, 'darwin');
  }, () => {
    events.push('connect');
    return workspace.promise;
  }, {
    open: () => { events.push('opening'); page.waiting = true; },
    waiting: () => page.waiting,
  }, 'darwin');
  return Object.assign(page, {
    events, window, run, ready: () => ready(),
    connected: () => { workspace.resolve('regularstaff://app/'); return launch; },
    fails: () => { workspace.reject(new Error('disk full')); return launch; },
  });
}

test('a restored step opens before the workspace connects and appears before recovery', async t => {
  const page = firstLaunch(t, { ...savedRun(), step: 'machines' });
  page.window.emit('ready-to-show');
  assert.deepEqual(page.events, ['regularstaff://update/', 'connect']);
  await page.run.loadOffer();
  assert.deepEqual(page.run.view(), { phase: 'running', step: 'machines', status: null, startedAt: page.run.view().startedAt, serverAnswers: false });
  page.ready();
  await page.connected();
  t.mock.timers.runAll();
  assert.deepEqual(page.events, ['regularstaff://update/', 'connect', 'show', 'resume']);
});

test('a silent update page cannot hide the window or stall recovery', t => {
  const page = firstLaunch(t, savedRun());
  t.mock.timers.tick(2_000);
  assert.deepEqual(page.events, ['regularstaff://update/', 'connect', 'show', 'resume']);
  page.ready(); // A late renderer must not start another recovery.
  assert.equal(page.events.length, 4);
});

test('a home that is ready within one second opens with no other page', async t => {
  const page = firstLaunch(t, null);
  t.mock.timers.tick(999);
  assert.deepEqual(page.events, ['connect']);
  await page.connected();
  t.mock.timers.runAll();
  assert.deepEqual(page.events, ['connect', 'regularstaff://app/']);
  page.window.emit('ready-to-show');
  assert.deepEqual(page.events, ['connect', 'regularstaff://app/', 'show']);
});

test('a slow home gets the opening page after one second, and a closed or replaced one stays so', async t => {
  for (const stays of [true, false]) await t.test(stays ? 'the page waits' : 'the person closed or left it', async t => {
    const page = firstLaunch(t, null);
    t.mock.timers.tick(1_000);
    assert.deepEqual(page.events, ['connect', 'opening']);
    page.waiting = stays;
    await page.connected();
    t.mock.timers.runAll();
    assert.deepEqual(page.events, ['connect', 'opening', ...(stays ? ['regularstaff://app/'] : [])]);
  });
  await t.test('a start that fails behind the page is reported', async t => {
    const page = firstLaunch(t, null);
    t.mock.timers.tick(1_000);
    await assert.rejects(page.fails(), /disk full/);
  });
});

function checkLinuxRecovery() {
  const Module = require('node:module');
  const fs = require('node:fs');
  const home = fs.mkdtempSync(join(require('node:os').tmpdir(), 'linux-launch-'));
  const original = Module._load;
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/linux_versions.js');
  const system = require('node:child_process');
  try {
    Module._load = function(request, parent, ...args) {
      if (parent?.filename === path) {
        if (request === 'node:os') return { userInfo: () => ({ homedir: home }) };
        if (request === 'node:path') return { join: (first, ...rest) => join(first === '/opt' ? home : first, ...rest) };
        if (request === 'node:child_process') return {
          execFileSync: (program, ...args) => program === '/usr/bin/sync' ? undefined : system.execFileSync(program, ...args),
        };
      }
      return original.call(this, request, parent, ...args);
    };
    const { LinuxVersions, packaged, program } = require(path);
    Module._load = original;
    const make = (dir, version) => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(join(dir, 'release.json'), JSON.stringify({ version, bridge: 8 }));
      fs.writeFileSync(join(dir, program), 'fixture', { mode: 0o700 });
    };
    fs.chmodSync(home, 0o770);
    make(packaged, '1.0.0');
    const versions = new LinuxVersions();
    const stage = version => {
      make(versions.staging, version);
      fs.mkdirSync(join(versions.staging, 'resources'), { mode: 0o700 });
      fs.chmodSync(join(versions.staging, 'resources'), 0o2700);
      new LinuxVersions().checkStaging(version);
      new LinuxVersions().stage(version);
      return join(versions.versions, version);
    };
    const select = () => LinuxVersions.locked(current => current.select());
    const shown = version => new LinuxVersions().shown(version);
    assert.equal(select(), packaged);
    const good = stage('1.0.2');
    assert.equal(select(), good);
    shown('1.0.2');
    const broken = stage('1.0.4');
    assert.equal(new LinuxVersions().pendingProgram, null);
    assert.equal(select(), broken);
    assert.equal(new LinuxVersions().pendingProgram, join(broken, program));
    assert.equal(select(), broken);
    const recovered = select();
    assert.equal(recovered, good);
    const { desktopWords } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/words.js'));
    const run = testRun({
      ...desktopWords(true), wasRefused: LinuxVersions.wasRefused, changed() {},
      store: { load: () => ({ ...savedRun(), step: 'mac', server: null, macTarget: '1.0.4' }) },
    });
    run.restore(JSON.parse(fs.readFileSync(join(recovered, 'release.json'), 'utf8')).version);
    assert.equal(run.view().phase, 'failed');
    assert.equal(run.view().detail, 'Version 1.0.4 did not start. You are back on version 1.0.2, and your work is still here.');
    assert.equal(run.view().retry, false);
    assert.equal(run.dismiss(), true);
    assert.equal(run.current(), false);
    shown('1.0.2');
    assert.equal(fs.existsSync(broken), false);
    for (const old of ['1.0.1', '1.0.2', '1.0.4']) assert.equal(new LinuxVersions().canOffer(old), false);
    assert.equal(new LinuxVersions().canOffer('1.0.5'), true);
    new LinuxVersions().trialFailure('1.0.5', { killed: true });
    assert.equal(new LinuxVersions().canOffer('1.0.5'), true);
    new LinuxVersions().trialFailure('1.0.5', { killed: true });
    assert.equal(new LinuxVersions().canOffer('1.0.5'), false);
    make(versions.staging, '1.0.7');
    fs.mkdirSync(join(versions.staging, 'public'), { mode: 0o755 });
    fs.chmodSync(join(versions.staging, 'public'), 0o755);
    assert.throws(() => versions.checkStaging('1.0.7'), /private/);
    assert.equal(select(), good);
    const crash = { killed: false, code: null, signal: 'SIGTRAP' };
    new LinuxVersions().trialFailure('1.0.6', { code: 'ENOMEM' });
    new LinuxVersions().trialFailure('1.0.6', crash);
    assert.equal(new LinuxVersions().canOffer('1.0.6'), true);
    new LinuxVersions().trialFailure('1.0.6', { ...crash, signal: 'SIGSEGV' });
    assert.equal(new LinuxVersions().canOffer('1.0.6'), false);
    fs.chmodSync(good, 0o770);
    assert.throws(select, /private/);
    fs.chmodSync(good, 0o700);
    make(packaged, '1.0.6');
    assert.equal(select(), packaged);
    fs.writeFileSync(join(versions.root, 'update.json'), '{}');
    assert.throws(select, /Unknown update/);
    const keep = join(versions.root, 'work');
    fs.writeFileSync(keep, 'draft');
    fs.renameSync(versions.versions, versions.versions + '-other');
    fs.symlinkSync(versions.versions + '-other', versions.versions);
    assert.throws(() => LinuxVersions.reset(), /copies folder/);
    fs.unlinkSync(versions.versions);
    fs.renameSync(versions.versions + '-other', versions.versions);
    LinuxVersions.reset();
    assert.equal(select(), packaged);
    assert.equal(fs.existsSync(good), false);
    assert.equal(fs.readFileSync(keep, 'utf8'), 'draft');
  } finally {
    Module._load = original;
    delete require.cache[path];
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// On Wayland `ready-to-show` often never comes, and a home can take long to answer.
function linuxLaunch() {
  const { openFirstWindow, showWhenReady } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'window_activation.js'));
  const events = [];
  const workspace = Promise.withResolvers();
  const page = { events, waiting: true, workspace };
  page.launch = openFirstWindow({ current: () => null }, url => events.push(url), () => workspace.promise, {
    open: () => showWhenReady({ show: () => events.push('show'), once: () => {} }, false, undefined, 'linux'),
    waiting: () => page.waiting,
  }, 'linux');
  return page;
}

test('the Linux window shows with no signal and before the workspace answers', async () => {
  if (process.platform === 'linux') checkLinuxRecovery();
  const page = linuxLaunch();
  assert.deepEqual(page.events, ['show']);
  page.workspace.resolve('regularstaff://app/');
  await page.launch;
  assert.deepEqual(page.events, ['show', 'regularstaff://app/']);
});

test('a page that the person chose during a slow Linux start stays, and a failed start is reported', async () => {
  const page = linuxLaunch();
  page.waiting = false;
  page.workspace.resolve('regularstaff://app/');
  await page.launch;
  assert.deepEqual(page.events, ['show']);
  const failed = linuxLaunch();
  failed.workspace.reject(new Error('disk full'));
  await assert.rejects(failed.launch, /disk full/);
});

test('quit before receipt, machine retry and Mac handoff survive separate launches with one install', async t => {
  const store = diskStore(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const expected = savedRun();
  const receipt = { from_sha: 'old', to_sha: 'next', attempt_id: 'receipt', state: 'done', deadline_at: null };
  const machine = { machine_id: 'desk', attempt_id: 'receipt', state: 'failed', can_retry: true, name: 'Desk' };
  let status = {
    app_sha: 'old', attempt: { ...receipt, attempt_id: 'prior' }, allowed_actions: ['update'],
    available: { app_sha: 'next', compatibility: { desktop_shell: { minimum_bridge_version: 3 } } },
    available_machines: [{ ...expected.server.machines[0], changed: true }],
  };
  let posts = 0, retries = 0, handoffs = 0;
  const launch = (version = '0.0.1') => {
    const run = testRun({
      address: () => home, store,
      server: () => ({
        status: async () => status,
        install: async () => {
          posts++;
          assert.deepEqual(store.load(home), { ...expected, server: { ...expected.server, receipt: null } });
          return new Promise(() => {});
        },
        retryMachine: async row => {
          assert.equal(row.machine_id, 'desk');
          retries++;
          status.machines = [{ ...machine, state: 'current', build_id: 'new' }];
        },
      }),
      checkMac: async () => false,
      installMac: async (floor, remember) => {
        assert.equal(floor, 3);
        remember('0.0.10');
        assert.equal(store.load(home).macTarget, '0.0.10');
        handoffs++;
        return true;
      },
      changed: () => {},
    });
    run.restore(version);
    return run;
  };
  let run = launch();
  await run.loadOffer();
  run.confirm();
  run.stop();
  run = launch();
  assert.equal(run.current(), true);
  // A relaunch waits for the server before it names a step.
  assert.deepEqual(run.view(), { phase: 'running', step: 'server', status: null, startedAt: run.view().startedAt, serverAnswers: false });
  status = { app_sha: 'next', writes_admitted: true, attempt: receipt, machines: [machine] };
  run.resume();
  await settle();
  assert.equal(store.load(home).server.receipt, 'receipt');
  assert.equal(store.load(home).retryStep, 'machines');
  run.stop();
  run = launch();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().status, null);
  run.resume();
  await settle();
  assert.equal(retries, 0);
  await run.retry();
  await settle();
  assert.equal(retries, 1);
  assert.equal(handoffs, 1);
  assert.equal(posts, 1);
  run.stop();
  run = launch('0.0.9');
  assert.match(run.view().detail, /0\.0\.9 instead of 0\.0\.10/);
  assert.equal(run.result(), null);
  assert.equal(run.view().retry, true);
  run.stop();
  run = launch('0.0.10');
  assert.deepEqual(run.result(), { attemptId: 'receipt', completedAt: Date.now() });
  assert.equal(run.current(), false);
  assert.equal(store.load(home), null);
});

test('another server never inherits a run and an expired record clears before any request', t => {
  const store = diskStore(t);
  const record = savedRun();
  for (const address of ['https://other.example', home]) {
    if (address === home) record.server.deadline = '2001-01-01T00:00:00Z';
    store.save(record);
    const run = testRun({ store, address: () => address, server: () => assert.fail('unexpected request') });
    run.restore('0.0.1');
    run.resume();
    assert.equal(run.current(), false);
    assert.deepEqual(run.view(), { phase: 'unavailable', status: null });
    assert.deepEqual(store.load(home), address === home ? null : record);
  }
});

test('the first reply from a superseding build clears the cover without an install', async t => {
  const store = diskStore(t);
  store.save(savedRun());
  let reads = 0;
  const run = testRun({
    store, address: () => home, changed: () => {},
    server: () => ({ status: async () => { reads++; return { app_sha: 'newer' }; } }),
  });
  run.restore('0.0.1');
  assert.equal(run.current(), true);
  run.resume();
  await settle();
  assert.equal(reads, 1);
  assert.equal(run.current(), false);
  assert.equal(run.view().phase, 'done');
  assert.equal(store.load(home), null);
});

test('a missing reply cannot trap the user and a previous attempt cannot satisfy the press', async t => {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const { UPDATE_WAIT_MS } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/configuration.js'));
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  store.save(record);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let offline = true;
  const run = testRun({
    store, address: () => home, changed: () => {},
    delay: async () => t.mock.timers.tick(UPDATE_WAIT_MS),
    server: () => ({ status: async () => {
      if (offline) throw new UpdateConnectionError('offline');
      return { app_sha: 'next', attempt: { attempt_id: 'prior', from_sha: 'old', to_sha: 'next' } };
    } }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  assert.equal(run.view().detail, 'offline');
  assert.equal(run.view().retry, true);
  offline = false;
  await run.retry();
  await settle();
  assert.match(run.view().detail, /different update attempt/);
  assert.equal(run.dismiss(), true);
  assert.equal(store.load(home), null);
});

// A home that counts the updates that it starts. As the real one, it answers a repeated request with the running update.
function askedHome(t) {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const offer = { app_sha: 'old', available: { app_sha: 'next' }, allowed_actions: ['update'], available_machines: [],
    writes_admitted: true, attempt: null };
  const server = { status: offer, silent: false, requests: 0, started: 0, lose: 'nothing', polls: [], store: diskStore(t) };
  server.arrive = () => {
    if (server.status.attempt?.state !== 'preparing') {
      server.started++;
      server.status = { ...offer, attempt: { attempt_id: `attempt-${server.started}`, from_sha: 'old', to_sha: 'next', state: 'preparing', deadline_at: null } };
    }
    return server.status.attempt;
  };
  server.launch = () => testRun({
    address: () => home, store: server.store, changed: () => {}, checkMac: async () => false, installMac: async () => false,
    delay: () => new Promise(resolve => server.polls.push(resolve)),
    server: () => ({
      status: async () => {
        if (server.silent) throw new UpdateConnectionError('Regular Staff cannot reach its server.');
        return server.status;
      },
      install: async status => {
        server.requests++;
        assert.equal(status.available.app_sha, 'next');
        const receipt = server.lose === 'request' ? null : server.arrive();
        if (server.lose !== 'nothing') throw new UpdateConnectionError('lost');
        return receipt;
      },
    }),
  });
  return server;
}

test('Try again sends a lost request again, and starts one update', async t => {
  const server = askedHome(t);
  let run = server.launch();
  await run.loadOffer();
  server.lose = 'request';
  run.confirm();
  await settle();
  assert.match(run.view().detail, /did not reach Regular Staff/);
  await run.retry();
  await settle();
  assert.equal(server.requests, 2);
  assert.match(run.view().detail, /did not reach Regular Staff/, 'a second loss says the same and stops');
  // A silent home gets a clear message at once, and each press asks it again.
  server.silent = true;
  for (let press = 0; press < 2; press++) {
    await run.retry();
    await settle();
    assert.equal(run.view().phase, 'failed');
    assert.equal(run.view().detail, 'Regular Staff cannot reach its server.');
    assert.equal(run.view().retry, true);
  }
  assert.equal(server.requests, 2);
  assert.deepEqual(server.polls, []);
  // The app can start again before the next press.
  run.stop();
  server.silent = false;
  server.lose = 'nothing';
  run = server.launch();
  run.restore('0.0.1');
  run.resume();
  await settle();
  assert.equal(server.requests, 2, 'only a press sends');
  await run.retry();
  await settle();
  assert.equal(run.view().phase, 'running');
  assert.deepEqual([server.requests, server.started], [3, 1]);
  run.stop();
});

test('Try again follows a request that arrived, and never asks for another version', async t => {
  await t.test('only the answer was lost', async t => {
    const server = askedHome(t);
    const run = server.launch();
    await run.loadOffer();
    server.lose = 'answer';
    run.confirm();
    await settle();
    assert.equal(run.view().phase, 'running');
    assert.deepEqual([server.requests, server.started], [1, 1]);
    run.stop();
  });
  for (const late of ['before the press', 'before the second request']) await t.test(`the request arrives late, ${late}`, async t => {
    const server = askedHome(t);
    const run = server.launch();
    await run.loadOffer();
    server.lose = 'request';
    run.confirm();
    await settle();
    server.lose = 'nothing';
    if (late === 'before the press') server.arrive();
    await run.retry();
    if (late !== 'before the press') server.arrive();
    await settle();
    assert.equal(run.view().phase, 'running');
    assert.equal(server.requests, late === 'before the press' ? 1 : 2);
    assert.equal(server.started, 1);
    run.stop();
  });
  await t.test('the home offers a newer version', async t => {
    const server = askedHome(t);
    const run = server.launch();
    await run.loadOffer();
    server.lose = 'request';
    run.confirm();
    await settle();
    server.status = { ...server.status, available: { app_sha: 'newer' } };
    await run.retry();
    await settle();
    assert.match(run.view().detail, /no longer available/);
    assert.equal(server.requests, 1);
    assert.equal(run.dismiss(), true);
  });
});

test('ten minutes without contact inside the server limit is not a failure, and the limit is', async t => {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const store = diskStore(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const record = savedRun();
  record.server.deadline = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  store.save(record);
  const polls = [];
  const run = testRun({
    store, address: () => home, changed: () => {},
    delay: () => new Promise(resolve => polls.push(resolve)),
    server: () => ({ status: async () => { throw new UpdateConnectionError('offline'); } }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  for (const phase of ['running', 'failed']) {
    t.mock.timers.tick(10 * 60 * 1000);
    polls.shift()();
    await settle();
    assert.equal(run.view().phase, phase);
  }
  assert.equal(run.view().retry, true);
  assert.equal(run.dismiss(), true);
});

test('a lost receipt that already expired clears without a Mac install', async t => {
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  store.save(record);
  const run = testRun({
    store, address: () => home, changed: () => {},
    server: () => ({ status: async () => ({
      app_sha: 'next', writes_admitted: true,
      attempt: { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: '2001-01-01T00:00:00Z' },
      machines: [{ attempt_id: 'receipt', machine_id: 'desk', state: 'current', build_id: 'new' }],
    }) }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  assert.equal(run.current(), false);
  assert.equal(store.load(home), null);
});

test('a reachable server with a stalled machine offers retry and exit', async t => {
  const { UPDATE_WAIT_MS } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/configuration.js'));
  const store = diskStore(t);
  store.save({ ...savedRun(), step: 'machines' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const run = testRun({
    store, address: () => home, changed: () => {},
    delay: async () => t.mock.timers.tick(UPDATE_WAIT_MS),
    server: () => ({ status: async () => ({
      app_sha: 'next', writes_admitted: true,
      attempt: { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: null },
      machines: [{ attempt_id: 'receipt', machine_id: 'desk', state: 'waiting' }],
    }) }),
  });
  run.restore('0.0.1');
  assert.deepEqual(run.view(), { phase: 'running', step: 'machines', status: null, startedAt: run.view().startedAt, serverAnswers: false });
  run.resume();
  await settle();
  assert.match(run.view().detail, /selected machines/);
  assert.equal(run.view().retry, true);
  assert.equal(run.dismiss(), true);
  assert.deepEqual(run.result(), { attemptId: 'receipt', completedAt: null });
});

test('only install uses Node fetch and a disconnect after headers counts as a lost reply', async t => {
  const Module = require('node:module');
  const load = Module._load;
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/server.js');
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const nativeFetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, json: async () => { throw new TypeError('terminated'); },
  }));
  const electronFetch = t.mock.fn(async () => ({ ok: true, json: async () => ({ app_sha: 'next' }) }));
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === path && request === 'electron') return { net: { fetch: electronFetch } };
    if (parent?.filename === path && request === '../client_identity') return { desktopIdentityHeaders: () => ({}) };
    return load.call(this, request, parent, ...rest);
  };
  try {
    const api = require(path).desktopUpdateServer(home);
    await assert.rejects(api.install({ app_sha: 'old', available: { app_sha: 'next' } }, new AbortController().signal),
      UpdateConnectionError);
    const signal = new AbortController().signal;
    assert.equal((await api.status(signal)).app_sha, 'next');
    await api.retry({ attempt_id: 'old', from_sha: 'old' }, signal);
    await api.retryMachine({ attempt_id: 'old', machine_id: 'desk' }, signal);
    assert.equal(nativeFetch.mock.callCount(), 1);
    assert.deepEqual(electronFetch.mock.calls.map(call => call.arguments[1].method), ['GET', 'POST', 'POST']);
  } finally {
    Module._load = load;
  }
});

test('a saved server retry survives quit before dispatch and never repeats after acceptance', async t => {
  const store = diskStore(t);
  store.save(savedRun());
  const failed = { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'failed', deadline_at: null };
  const replacement = { ...failed, attempt_id: 'replacement', state: 'done' };
  let current = { app_sha: 'old', state: 'failed', writes_admitted: false, allowed_actions: [], attempt: failed,
    card: { experience: { failure: { previous_version_available: false } } } };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let retries = 0, installs = 0, paused = false;
  let nextPoll, interval;
  async function poll() { nextPoll(); await settle(); }
  const launch = () => {
    const run = testRun({
      address: () => home, store, changed: () => {},
      delay: (_, ms) => new Promise(resolve => { nextPoll = resolve; interval = ms; }),
      server: () => ({
        status: async () => paused ? new Promise(() => {}) : current,
        install: async () => { installs++; },
        retry: async prior => {
          assert.equal(prior.attempt_id, failed.attempt_id);
          retries++;
          current = { app_sha: 'next', writes_admitted: true, attempt: replacement,
            machines: [{ machine_id: 'desk', attempt_id: 'replacement', state: 'current', build_id: 'new' }] };
          return new Promise(() => {}); // Quit again after acceptance, before receipt.
        },
      }),
      installMac: async () => false,
    });
    run.restore('0.0.1');
    run.resume();
    return run;
  };
  let run = launch();
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().retry, false);
  assert.equal(interval, 500);
  await run.retry();
  assert.equal(retries, 0);
  const until = run.view().retryUntil;
  assert.equal(until, Date.now() + 60_000);
  t.mock.timers.tick(500);
  current = { ...current, writes_admitted: true, card: { experience: { failure: { previous_version_available: true } } } };
  await poll();
  assert.equal(run.view().retryUntil, until);
  assert.equal(run.view().restored, true);
  t.mock.timers.tick(59_499);
  run.stop();
  run = launch();
  await settle();
  assert.equal(interval, 500);
  t.mock.timers.tick(1);
  await poll();
  assert.equal(interval, 2_000);
  current = { ...current, allowed_actions: ['retry'] };
  await poll();
  assert.equal(run.view().retry, true);
  current = { ...current, writes_admitted: false };
  await run.retry();
  await settle();
  assert.equal(run.view().retry, false);
  assert.equal(retries, 0, 'permission changed between display and click');
  current = { ...current, writes_admitted: true, attempt: { ...failed, attempt_id: 'another' } };
  await poll();
  assert.equal(run.view().retry, false);
  current = { ...current, attempt: failed };
  await poll();
  assert.equal(run.view().retry, true);
  assert.equal(retries, 0);
  run.stop();
  run = launch();
  await settle();
  assert.equal(retries, 0, 'a saved failure alone does not authorize retry');
  assert.equal(run.view().retry, true);
  paused = true;
  await run.retry();
  run.stop();
  assert.equal(store.load(home).server.receipt, null);
  assert.equal(store.load(home).server.priorAttempt, failed.attempt_id);
  assert.equal(retries, 0);
  paused = false;
  run = launch();
  await settle();
  assert.equal(retries, 1);
  run.stop();
  run = launch();
  await settle();
  assert.equal(run.view().phase, 'done');
  assert.equal(retries, 1);
  assert.equal(installs, 0);
  assert.equal(store.load(home), null);
});

test('one lost answer after a server retry keeps the update running', async t => {
  const { UpdateConnectionError } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const store = diskStore(t);
  store.save(savedRun());
  const failed = { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'failed', deadline_at: null };
  let away = false, retries = 0;
  const polls = [];
  const run = testRun({
    address: () => home, store, changed: () => {},
    delay: signal => new Promise(() => polls.push(signal)),
    server: () => ({
      status: async () => {
        if (away) throw new UpdateConnectionError('away');
        return { app_sha: 'old', writes_admitted: true, allowed_actions: ['retry'], attempt: failed };
      },
      retry: async () => { retries++; away = true; throw new UpdateConnectionError('lost'); },
    }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  await run.retry();
  await settle();
  assert.equal(retries, 1);
  assert.equal(run.view().phase, 'running');
  assert.equal(polls.filter(signal => !signal.aborted).length, 1);
  run.stop();
});

test('a confirmation without a receipt expires in one day even if file removal fails', t => {
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  record.savedAt -= 24 * 60 * 60 * 1000;
  store.save(record);
  const warning = t.mock.method(console, 'warn', () => {});
  const blocked = { ...store, clear() { throw new Error('EPERM'); } };
  for (const files of [blocked, store]) {
    const run = testRun({ address: () => home, store: files });
    run.restore('0.0.1');
    run.resume();
    assert.equal(run.current(), false);
    assert.equal(run.view().phase, 'unavailable');
  }
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(store.load(home), null);
});

test('malformed records cannot activate the cover or authorize an install', t => {
  const store = diskStore(t);
  const record = savedRun();
  for (const change of [
    { savedAt: 'yesterday' }, { step: 'unknown' }, { server: null },
    { server: { ...record.server, machines: [null] } },
    { server: { ...record.server, minimumBridge: '3' } },
    { step: 'mac', macTarget: {} }, { failure: { phase: 'running' } },
  ]) {
    store.save({ ...record, ...change });
    const run = testRun({ address: () => home, store });
    run.restore('0.0.1');
    assert.equal(run.current(), false);
    assert.equal(run.view().phase, 'unavailable');
  }
});

// A confirmation from another device, as GET /api/updates carries it on the attempt.
function confirmedAttempt(change = {}, confirmation = {}) {
  return {
    attempt_id: 'from-iphone', from_sha: 'old', to_sha: 'next', state: 'preparing', detail: null, deadline_at: null,
    interruption: null,
    confirmation: {
      client: { kind: 'ios', device_id: 'owner-iphone', version: '0.0.3816' }, mac: true,
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      machines: [{ machine_id: 'desk', target_build_id: 'new' }], minimum_bridge_version: 1, ...confirmation,
    },
    ...change,
  };
}
const deskUpdating = { machine_id: 'desk', name: 'Desk', attempt_id: 'from-iphone', state: 'updating', build_id: 'old', target_build_id: 'new' };
const deskCurrent = { ...deskUpdating, state: 'current', build_id: 'new' };
const serverRunning = (attempt = confirmedAttempt()) =>
  ({ app_sha: 'old', writes_admitted: false, allowed_actions: [], attempt, machines: [deskUpdating] });
const serverFinished = (attempt = confirmedAttempt()) =>
  ({ app_sha: 'next', writes_admitted: true, allowed_actions: [], attempt: { ...attempt, state: 'done' }, machines: [deskCurrent] });

// A Mac app with a real store, a native updater over a fictional feed, and a server that counts installs.
function adoptionHarness(t, { release = { version: '0.0.3', bridgeVersion: 1 } } = {}) {
  const store = diskStore(t);
  let run;
  const native = nativeHarness(() => run?.current() ?? false, release);
  t.after(() => { run?.stop(); native.updater.stop(); });
  const harness = {
    store, native, status: null, serverInstalls: 0, saves: [], polls: [],
    start(server) {
      run = testRun({
        address: () => home, store,
        server: () => server ?? ({
          status: async () => harness.status,
          install: async () => { harness.serverInstalls++; throw new Error('No second install.'); },
          retry: async () => { harness.serverInstalls++; throw new Error('No second install.'); },
        }),
        checkMac: native.updater.checkForOffer,
        installMac: native.updater.installForUpdate,
        changed: () => {},
        delay: () => new Promise(resolve => harness.polls.push(resolve)),
      });
      return run;
    },
    // The screens save the draft. The result says whether they could.
    protect: (saved = true) => async () => { harness.saves.push(saved); return saved; },
    async poll() { harness.polls.shift()?.(); await settle(); },
  };
  harness.start();
  return harness;
}

test('iPhone confirmation updates an open Mac with an unsaved draft', async t => {
  for (const kind of ['ios', 'browser']) {
    await t.test(kind === 'ios' ? 'from the iPhone' : 'from a web browser', async t => {
      const harness = adoptionHarness(t);
      let run = harness.start();
      await settle();
      const attempt = confirmedAttempt({}, { client: { kind, device_id: `owner-${kind}`, version: '1' } });
      // While the server installs, the screens show its progress. The Mac app waits.
      harness.status = serverRunning(attempt);
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      assert.deepEqual(harness.saves, []);
      harness.status = serverFinished(attempt);
      assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
      // The draft is saved before anything else changes, and the receipt is the other device's.
      assert.deepEqual(harness.saves, [true]);
      assert.equal(harness.store.load(home).server.receipt, 'from-iphone');
      assert.equal(harness.store.load(home).server.expiresAt, attempt.confirmation.expires_at);
      // The next status read is a duplicate of the same receipt.
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      await settle();
      // Writes reopened and the selected build matches: the feed is read again, then one verified restart.
      assert.deepEqual(harness.native.requests.map(candidate => candidate.version), ['0.0.3']);
      assert.equal(harness.native.restarts(), 1);
      assert.equal(harness.serverInstalls, 0);
      assert.deepEqual(harness.saves, [true]);
      assert.equal(harness.store.load(home).macTarget, '0.0.3');
      // The relaunched app checks its version, opens on Updated and never adopts the attempt again.
      run.stop();
      run = harness.start();
      run.restore('0.0.3');
      assert.ok(Number.isFinite(run.result().completedAt));
      assert.equal(run.result().attemptId, 'from-iphone');
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      // The app changes to another server and comes back while the confirmation is still open.
      for (const address of ['https://another.example', home]) harness.store.forgetOtherUpdates(address);
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      assert.equal(harness.native.restarts(), 1);
      assert.deepEqual(harness.saves, [true]);
    });
  }
});

test('a Mac press is never adopted a second time from its own receipt', async t => {
  const harness = adoptionHarness(t);
  const offer = { available: { app_sha: 'next' }, app_sha: 'old', allowed_actions: ['update'], available_machines: [] };
  const attempt = confirmedAttempt({ attempt_id: 'from-this-mac' }, { client: { kind: 'desktop', device_id: 'this-mac', version: '1' }, machines: [] });
  let installs = 0;
  const run = harness.start({
    status: async () => harness.status,
    install: async () => { installs++; harness.status = { ...serverRunning(attempt), machines: [] }; return attempt; },
  });
  harness.status = offer;
  await run.loadOffer();
  run.confirm();
  await settle();
  assert.equal(installs, 1);
  // The receipt is settled for this server from the moment it arrives, not only when the run ends.
  assert.equal(harness.store.handled(home), 'from-this-mac');
  assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
  harness.status = { ...serverFinished(attempt), machines: [] };
  await harness.poll();
  assert.equal(harness.native.restarts(), 1);
  assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
  assert.equal(installs, 1);
  assert.deepEqual(harness.saves, []);
});

test('a Mac that reconnects after the server finished still restarts once, and only for a release', async t => {
  await t.test('a newer Mac release', async t => {
    const harness = adoptionHarness(t);
    const run = harness.start();
    await settle();
    harness.status = serverFinished();
    assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
    await settle();
    assert.equal(harness.native.restarts(), 1);
    assert.equal(harness.serverInstalls, 0);
  });
  await t.test('no newer Mac release', async t => {
    const harness = adoptionHarness(t, { release: null });
    const run = harness.start();
    await settle();
    harness.status = serverFinished();
    assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
    // Nothing paused the workspace, and the attempt is settled for this server.
    assert.deepEqual(harness.saves, []);
    assert.equal(run.current(), false);
    assert.equal(harness.store.handled(home), 'from-iphone');
  });
});

test('stale, superseded and historical receipts start nothing', async t => {
  const harness = adoptionHarness(t);
  const run = harness.start();
  await settle();
  const past = new Date(Date.now() - 1000).toISOString();
  for (const status of [
    serverRunning({ ...confirmedAttempt(), confirmation: null }),
    serverRunning(confirmedAttempt({}, { expires_at: past })),
    serverRunning(confirmedAttempt({}, { mac: false })),
    serverRunning(confirmedAttempt({ state: 'failed' })),
    { ...serverFinished(), app_sha: 'newer' },
    { ...serverRunning(), app_sha: 'unrelated' },
  ]) assert.equal(await run.adopt(status, harness.protect()), 'ignored');
  assert.deepEqual(harness.saves, []);
  assert.equal(run.current(), false);
  assert.equal(harness.store.load(home), null);
});

test('a failed save keeps the workspace and a later save adopts the same confirmation', async t => {
  const harness = adoptionHarness(t);
  const run = harness.start();
  await settle();
  harness.status = serverFinished();
  assert.equal(await run.adopt(harness.status, harness.protect(false)), 'unprotected');
  assert.equal(run.current(), false);
  assert.equal(harness.store.load(home), null);
  assert.equal(harness.store.handled(home), null);
  assert.equal(await run.adopt(harness.status, harness.protect(true)), 'adopted');
  assert.deepEqual(harness.saves, [false, true]);
});

test('a failed verification stays a Mac retry, and a newer confirmation replaces a failed run', async t => {
  const harness = adoptionHarness(t, { release: null });
  const run = harness.start();
  await settle();
  harness.native.releases('0.0.3', 1, true);
  harness.status = serverFinished();
  assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().mac, true);
  assert.equal(run.view().retry, true);
  assert.equal(harness.native.restarts(), 0);
  harness.native.releases('0.0.3', 1);
  await run.retry();
  await settle();
  assert.equal(harness.native.restarts(), 1);
  assert.equal(harness.serverInstalls, 0);

  // A failed run gives way to a newer confirmation, which the owner pressed on the iPhone.
  const second = adoptionHarness(t, { release: null });
  const failing = second.start();
  await settle();
  second.native.releases('0.0.3', 1, true);
  second.status = serverFinished();
  assert.equal(await failing.adopt(second.status, second.protect()), 'adopted');
  await settle();
  assert.equal(failing.view().phase, 'failed');
  second.native.releases('0.0.4', 1);
  const newer = confirmedAttempt({ attempt_id: 'iphone-later', from_sha: 'next', to_sha: 'newer' });
  second.status = { ...serverFinished(newer), app_sha: 'newer', machines: [{ ...deskCurrent, attempt_id: 'iphone-later' }] };
  assert.equal(await failing.adopt(second.status, second.protect()), 'adopted');
  assert.equal(second.store.load(home).server.receipt, 'iphone-later');
  await settle();
  assert.equal(second.native.restarts(), 1);
  assert.equal(second.serverInstalls, 0);
});

test('a confirmation that changes only the server shows nothing on the Mac', async t => {
  const harness = adoptionHarness(t, { release: null });
  const run = harness.start();
  await settle();
  // Risk: the Mac app took the window while the server installed and then opened on Updated,
  // although no Mac release existed. It waits for the server and the selected machine instead.
  for (const status of [
    serverRunning(),
    { ...serverFinished(), writes_admitted: false },
    { ...serverFinished(), machines: [deskUpdating] },
    { ...serverFinished(), machines: [{ ...deskCurrent, build_id: 'other' }] },
  ]) assert.equal(await run.adopt(status, harness.protect()), 'ignored');
  assert.equal(harness.store.handled(home), null, 'a waiting confirmation stays open for the next check');
  assert.equal(await run.adopt(serverFinished(), harness.protect()), 'ignored');
  assert.deepEqual(harness.saves, []);
  assert.equal(run.current(), false);
  assert.equal(run.view().phase, 'unavailable');
  assert.equal(run.result(), null);
  assert.equal(harness.native.restarts(), 0);
  assert.equal(harness.store.handled(home), 'from-iphone');
});

test('a signed restart after commit still requires the selected machine and its retry on the same receipt', async t => {
  const store = diskStore(t);
  const record = savedRun();
  store.save(record);
  const machine = { attempt_id: 'receipt', machine_id: 'desk', name: 'Desk', state: 'updating', build_id: 'old' };
  const confirmation = { mac: true, expires_at: new Date(Date.now() + 60000).toISOString(),
    minimum_bridge_version: 3, machines: record.server.machines };
  const status = { app_sha: 'next', writes_admitted: false, machines: [machine],
    attempt: { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: null, confirmation } };
  let run, retries = 0;
  const native = nativeHarness(() => run?.current() ?? false, { version: '0.0.2', bridgeVersion: 3, resumesMachines: true });
  t.after(() => native.updater.stop());
  const polls = [];
  const start = version => {
    run = testRun({
      address: () => home, store, changed: () => {}, installMac: native.updater.installForUpdate,
      server: () => ({
        status: async () => status,
        retryMachine: async row => {
          assert.equal(row.machine_id, 'desk');
          retries++;
          machine.state = 'current';
        },
      }),
      delay: () => new Promise(resolve => polls.push(resolve)),
    });
    run.restore(version);
    run.resume();
  };
  start('0.0.1');
  await settle();
  assert.equal(native.restarts(), 0, 'commit without write admission cannot start the Mac');
  status.writes_admitted = true;
  polls.shift()();
  await settle();
  assert.equal(native.restarts(), 1);
  assert.equal(store.load(home).awaitMachines, true);
  run.stop();
  machine.state = 'failed';
  machine.can_retry = true;
  start('0.0.2');
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().mac, false);
  assert.equal(run.result(), null);
  await run.retry();
  await settle();
  assert.equal(retries, 1);
  assert.equal(run.view().step, 'machines', 'a current report with the wrong build is insufficient');
  machine.build_id = 'new';
  polls.shift()();
  await settle();
  assert.equal(run.result().attemptId, 'receipt');
  assert.equal(native.restarts(), 1, 'a machine retry cannot restart the app twice');
  assert.equal(store.load(home), null);
  run.stop();
});

test('an update that desktop 0.0.4638 started ends once in the new app', async t => {
  // These files are what 0.0.4638 wrote before its restart. The next release reads them first.
  const written = {
    version: 1, savedAt: 1797977222525, address: home, retryStep: null, step: 'mac', macTarget: '0.0.9999', failure: null,
    server: { from: 'old', to: 'next', priorAttempt: null, receipt: 'receipt', deadline: '2026-12-22T22:22:02.519Z',
      machines: [{ machine_id: 'desk', target_build_id: 'new' }], minimumBridge: 3, expiresAt: '2026-12-23T22:07:02.524Z' },
  };
  for (const [press, record] of [['Mac', { ...written, awaitMachines: true }], ['iPhone', written]]) {
    await t.test(`from the ${press}`, async t => {
      const store = diskStore(t);
      t.mock.timers.enable({ apis: ['Date'], now: written.savedAt + 60_000 });
      store.save(record);
      writeFileSync(join(store.folder, `handled-update-${createHash('sha256').update(home).digest('hex')}.json`),
        JSON.stringify({ address: home, attemptId: 'receipt' }));
      const machine = { attempt_id: 'receipt', machine_id: 'desk', name: 'Desk', state: 'updating', build_id: 'old' };
      const status = { app_sha: 'next', writes_admitted: true, machines: [machine], attempt: {
        attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: written.server.deadline,
        confirmation: { mac: true, expires_at: written.server.expiresAt, minimum_bridge_version: 3, machines: written.server.machines } } };
      const polls = [];
      const run = testRun({
        address: () => home, store, changed: () => {}, checkMac: async () => true,
        installMac: () => assert.fail('a second Mac install'),
        server: () => ({ status: async () => status, install: () => assert.fail('a second server install') }),
        delay: () => new Promise(resolve => polls.push(resolve)),
      });
      run.restore('0.0.9999');
      run.resume();
      await settle();
      if (press === 'Mac') assert.equal(run.view().step, 'machines');
      Object.assign(machine, { state: 'current', build_id: 'new' });
      polls.shift()?.();
      await settle();
      assert.deepEqual(run.result(), { attemptId: 'receipt', completedAt: Date.now() });
      assert.equal(store.load(home), null);
      assert.equal(await run.adopt(status, () => assert.fail('the finished update started again')), 'ignored');
    });
  }
});

test('the numbered feed uses the exact desktop tag link from GitHub', async () => {
  const Module = require('node:module');
  const feedPath = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'updates/feed.js');
  const originalLoad = Module._load;
  let repository = 'regularstaff/regular-staff';
  const linux = [], years = [];
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === feedPath) {
      if (request === 'electron') return {
        app: { getAppPath: () => '/fictional' },
        net: { fetch: async (url) => {
          const page = Number(/^https:\/\/api\.github\.com\/repositories\/1308911820\/releases\?per_page=100&page=(\d+)$/.exec(url)[1]);
          if (page > 10) return new Response('{}', { status: 422 });
          if (years.length) return Response.json(years.slice((page - 1) * 100, page * 100));
          assert.equal(page, 1);
          return Response.json([...linux, { tag_name: 'mac-v1.2.3', draft: false, prerelease: false,
            html_url: `https://github.com/${repository}/releases/tag/mac-v1.2.3` }]);
        } },
      };
      if (request === 'node:fs/promises') return { readFile: async () => '{}' };
    }
    return originalLoad.call(this, request, parent, ...rest);
  };
  try {
    const { updateFeed, releaseFeed } = require(feedPath);
    assert.equal(await releaseFeed('linux'), null);
    for (const [tag, draft, prerelease] of [
      ['linux-v2.0.10', false, false], ['linux-v3.0.0', true, false],
      ['linux-v4.0.0', false, true], ['linux-v2.0.9', false, false],
    ]) linux.push({ tag_name: tag, draft, prerelease, html_url: `https://github.com/${repository}/releases/tag/${tag}` });
    assert.deepEqual(await releaseFeed('linux'), {
      url: 'https://github.com/regularstaff/regular-staff/releases/download/linux-v2.0.10/', version: '2.0.10',
    });
    linux[0].draft = true;
    assert.equal((await releaseFeed('linux')).version, '2.0.9');
    assert.equal(await updateFeed(), 'https://github.com/regularstaff/regular-staff/releases/download/mac-v1.2.3/');
    repository = 'example-owner/example-app';
    assert.equal(await updateFeed(), 'https://github.com/example-owner/example-app/releases/download/mac-v1.2.3/');
    for (repository of ['other/path/extra', 'someone/panels?tag=', 'someone/..'])
      await assert.rejects(updateFeed(), /differs from the official repository/);

    // Years later: an app with the old ID still finds the package under its ID, and no newer one.
    repository = 'regularstaff/regular-staff';
    const entry = tag => ({ tag_name: tag, draft: false, prerelease: false,
      html_url: `https://github.com/${repository}/releases/tag/${tag}` });
    for (let version = 12500; version > 12000; version--) years.push(entry(`mac-v0.0.${version}`));
    years.push(entry('desktop-v0.0.12000'), entry('desktop-v0.0.11442'));
    assert.match(await updateFeed(), /\/mac-v0\.0\.12500\/$/);
    // The rule in version 0.0.11442, the last one with the old ID.
    const old = years.map(({ tag_name }) => /^desktop-v0\.0\.(\d+)$/.exec(tag_name)?.[1]).filter(Boolean);
    assert.equal(Math.max(...old), 12000);
    // GitHub answers page 11 with an error. The last package under the old ID is on page 10 then.
    years.splice(0, years.length, entry('mac-v0.0.12600'), ...Array(949).fill(entry('server-1')), entry('desktop-v0.0.12000'),
      ...Array(200).fill(entry('server-1')));
    assert.match(await updateFeed(), /\/mac-v0\.0\.12600\/$/);
    assert.equal(years.slice(900, 1000).findIndex(({ tag_name }) => tag_name === 'desktop-v0.0.12000'), 50);
    years[999] = entry('mac-v0.0.12601');
    assert.match(await updateFeed(), /\/mac-v0\.0\.12601\/$/);
    // A publication can stop at each request to GitHub, before or after GitHub did the work. After the next
    // try, both releases are public. A mac-v release is never public before the package for the old ID.
    const { mkdirSync, mkdtempSync, rmSync, statSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    process.env.GITHUB_REPOSITORY ??= 'regularstaff/regular-staff';
    const { movePackageNeeded, publish } = await import('../../scripts/publish_mac.mjs');
    const folder = mkdtempSync(join(tmpdir(), 'regular-staff-publication-'));
    const fill = (name, files) => {
      mkdirSync(join(folder, name), { recursive: true });
      for (const file of files) writeFileSync(join(folder, name, file), file);
    };
    fill('plain', ['Regular-Staff-arm64.zip', 'Regular-Staff.dmg', 'latest-mac.yml']);
    fill('with-old', ['Regular-Staff-arm64.zip', 'Regular-Staff.dmg', 'latest-mac.yml']);
    fill('with-old/old-app', ['Panels-mac-arm64.zip', 'latest-mac.yml']);
    const uploaded = (name, size = 9) => ({ name, size, state: 'uploaded' });
    const github = () => {
      const all = [{ id: 1, tag_name: 'desktop-v0.0.11442', draft: false, prerelease: false,
        assets: ['Panels-mac-arm64.zip', 'latest-mac.yml', 'Regular-Staff.dmg'].map(name => uploaded(name)) }];
      let id = 1;
      const failures = [], steps = [];
      // The list shows these as they were, until the next wait.
      const late = new Map();
      const shown = pattern => all.some(release => !release.draft && pattern.test(release.tag_name));
      const step = (name, work, changed) => {
        steps.push(name);
        const [failing, moment] = failures[0] ?? [];
        const fails = failing === name;
        if (fails) failures.shift();
        if (fails && moment === 'late') late.set(changed.id, JSON.stringify(changed));
        if (!fails || moment !== 'before') work(fails && moment === 'short');
        assert(!shown(/^mac-v/) || shown(/^desktop-v0\.0\.(?!11442$)/), 'mac-v must not be public alone');
        if (fails && moment !== 'short') throw new Error(`HTTP 500 at ${name}`);
      };
      const remove = number => all.splice(all.findIndex(release => release.id === number), 1);
      const gh = args => {
        if (args.includes('--paginate')) return [...all.filter(release => !late.has(release.id)).map(release => JSON.stringify(release)), ...late.values()].join('\n');
        const last = Number(args.find(arg => arg.startsWith('repos/'))?.split('/').at(-1));
        const release = all.find(one => one.id === last);
        if (args.length === 2) {
          step('read', () => {});
          if (!release) throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)\n' });
          return JSON.stringify(release);
        }
        if (args.includes('DELETE')) step('delete', () => { assert(release.draft, 'a public release stays'); remove(last); }, release);
        else if (args.includes('PATCH')) step(`publish ${release.tag_name.split('-')[0]}`, () => {
          assert(args.includes('draft=false'));
          assert(args.includes(`make_latest=${release.tag_name.startsWith('mac-v')}`));
          release.draft = false;
        }, release);
        else {
          assert.deepEqual(args.slice(0, 2), ['release', 'create']); assert(args.includes('--draft'));
          const tag = args[2], files = args.slice(3, args.indexOf('--repo')), kind = tag.split('-')[0];
          const release = { id: ++id, tag_name: tag, draft: true, prerelease: false, assets: [] };
          step(`create ${kind}`, () => all.push(release));
          files.forEach((file, index) => {
            const name = file.split('/').at(-1);
            step(`upload ${kind} ${index}`, short => release.assets.push(uploaded(name, statSync(file).size - (short ? 1 : 0))));
          });
        }
        return '';
      };
      return { all, failures, steps, gh, shown, wait: async () => late.clear() };
    };
    const attempt = async (site, version, withOld) => {
      try { await publish(site.gh, join(folder, withOld ? 'with-old' : 'plain'), version, 'commit', site.wait); return true; }
      catch (error) { assert.match(String(error), /HTTP 500|GitHub shows no|No mac-v release is made/); return false; }
    };
    try {
      const clean = github();
      clean.all.push({ id: 90, tag_name: 'mac-v0.0.11500', draft: false, prerelease: false, assets: [] });
      assert.equal(movePackageNeeded(clean.gh), true, 'an earlier desktop-v release has a disk image and moves nobody');
      clean.all.pop();
      assert(await attempt(clean, '0.0.12000', true));
      assert.equal(movePackageNeeded(clean.gh), false);
      assert.equal(clean.steps.length, 9);
      for (const release of clean.all.slice(1)) {
        release.draft = true;
        assert.equal(movePackageNeeded(clean.gh), true, `${release.tag_name} is only a draft`);
        release.draft = false;
      }
      const site = github();
      assert.equal(await attempt(site, '0.0.12000', false), false, 'without the package for the old ID, nothing is public');
      assert.equal(site.steps.length, 0);
      for (const name of clean.steps) for (const moment of ['before', 'after', ...name.startsWith('upload') ? ['short'] : [], ...name.startsWith('publish') ? ['late'] : []])
        for (const removal of [null, ['delete', 'before'], ['delete', 'after'], ['delete', 'late'], ['read', 'before']])
        for (const nextRun of [false, true]) {
          const site = github(), label = `${name} ${moment}, then ${removal}, ${nextRun ? 'a newer run' : 'the same run'}`;
          site.failures.push([name, moment]);
          if (removal) site.failures.push(removal);
          assert.equal(await attempt(site, '0.0.12000', true), false, label);
          const publicBefore = site.all.filter(release => !release.draft).map(release => release.id);
          let withOld = true, version = '0.0.12000', done = false;
          for (let turn = 0; turn < 3 && !done; turn++) {
            if (nextRun) { withOld = movePackageNeeded(site.gh); version = `0.0.${12003 + turn * 3}`; }
            done = await attempt(site, version, withOld);
          }
          assert(done && site.shown(/^mac-v/), label);
          assert.equal(movePackageNeeded(site.gh), false, label);
          assert(publicBefore.every(id => site.all.some(release => release.id === id)), label);
          if (!nextRun) assert.deepEqual(site.all.map(release => [release.tag_name, release.draft]),
            [['desktop-v0.0.11442', false], ['desktop-v0.0.12000', false], ['mac-v0.0.12000', false]], label);
        }
    } finally { rmSync(folder, { recursive: true, force: true }); }
  } finally {
    Module._load = originalLoad;
  }
});
