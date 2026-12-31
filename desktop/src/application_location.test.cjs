const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');
const { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { hostname, tmpdir } = require('node:os');
const Module = require('node:module');

function loadBuilt(file, electron) {
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, file);
  const originalLoad = Module._load;
  Module._load = function(request, parent, ...rest) {
    if (request === 'electron' && parent?.filename === path) return electron;
    return originalLoad.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[path];
    return require(path);
  } finally { Module._load = originalLoad; }
}

const loadInstallation = electron => loadBuilt('application_location.js', electron).prepareApplicationLocation;

async function withMac(callback) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try { await callback(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}

function host({ packaged = true, installed = false, response = 0, move = () => true } = {}) {
  const messages = [];
  let moves = 0;
  return {
    messages,
    moves: () => moves,
    app: {
      name: 'Fictional Studio',
      isPackaged: packaged,
      isInApplicationsFolder: () => installed,
      moveToApplicationsFolder: () => { moves++; return move(); },
    },
    dialog: { showMessageBox: async options => { messages.push(options); return { response }; } },
  };
}

test('ordinary installed apps, development launches, and other platforms never prompt or move', async () => {
  await withMac(async () => {
    for (const options of [{ installed: true }, { packaged: false }]) {
      const native = host(options);
      assert.equal(await loadInstallation(native)(), true);
      assert.equal(native.messages.length, 0);
      assert.equal(native.moves(), 0);
    }
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const native = host();
    assert.equal(await loadInstallation(native)(), true);
    assert.equal(native.messages.length, 0);
    assert.equal(native.moves(), 0);
  });
});

test('a new name moves the previous install and its data once, respects an existing destination and asks for permissions again', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'personnel-install-'));
  const original = join(folder, 'Personnel.app');
  const executable = process.execPath;
  t.after(() => {
    process.execPath = executable;
    rmSync(folder, { recursive: true, force: true });
  });
  const native = host({ installed: true });
  const relaunch = t.mock.fn();
  native.app.relaunch = relaunch;
  native.app.exit = t.mock.fn();
  await withMac(async () => {
    const prepare = loadInstallation(native);
    process.execPath = join(original, 'Contents', 'MacOS', 'Panels');
    assert.equal(await prepare(), false);
    assert.equal(relaunch.mock.calls[0].arguments[0].execPath, join(original, 'Contents', 'Helpers', 'rename-app'));
    mkdirSync(join(folder, 'Fictional Studio.app'));
    assert.equal(await prepare(), true);
    process.execPath = join(folder, 'Custom.app', 'Contents', 'MacOS', 'Panels');
    assert.equal(await prepare(), true);
    assert.equal(relaunch.mock.callCount(), 1);
    assert.equal(native.app.exit.mock.callCount(), 1);
  });

  // The data folder gets the product name as well. Each case lists the files before and after.
  const machine = 'Panels/executor-typescript/data';
  const saved = ['Panels/server.json', 'Panels/Local Storage/text'];
  const moved = ['Regular Staff/Local Storage/text', 'Regular Staff/server.json'];
  const electron = ['Regular Staff/Cookies-journal', 'Regular Staff/Local State', 'Regular Staff/Local Storage/other'];
  const cases = {
    'a new computer': { before: [], after: [] },
    'the new folder exists and is empty': { before: saved, empty: 'Regular Staff', after: moved },
    'the new folder has only files of Electron': {
      before: [...saved, 'Panels/Cookies', ...electron], after: ['Regular Staff/Cookies', electron[1], ...moved] },
    'an installed copy': { before: [...saved, 'Panels/.DS_Store'], after: moved },
    'machine code of an earlier join': { before: [...saved, machine], after: [machine, ...moved] },
    'only machine code': { before: [machine], after: [machine] },
    'an old folder with no files of the app': { before: [...moved, 'Panels/.DS_Store'], after: moved },
    'a power cut': { before: [saved[0], moved[0], 'Regular Staff/moving-data-folder.json'], after: moved },
    'a power cut after the last file': { before: [...moved, 'Regular Staff/moving-data-folder.json'], after: moved },
    'an older copy that started again': { before: ['Panels/server.json', ...moved], after: ['Panels/server.json', ...moved] },
    'an older copy that runs': { before: saved, after: [...saved].sort(), runs: true },
  };
  for (const [name, { before, after, empty = '', runs = false }] of Object.entries(cases)) {
    const home = mkdtempSync(join(folder, 'home-'));
    const support = join(home, 'Library/Application Support');
    mkdirSync(join(support, empty), { recursive: true });
    for (const file of before) {
      mkdirSync(join(support, file, '..'), { recursive: true });
      writeFileSync(join(support, file), '');
    }
    let used, locked = 0;
    const app = {
      setPath: (_name, path) => { used = path; },
      requestSingleInstanceLock: () => !runs && Boolean(++locked),
      releaseSingleInstanceLock: () => { locked--; },
    };
    assert.equal(loadBuilt('data_folder.js', { app }).moveDataFolder(home), !runs, name);
    const files = readdirSync(support, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(support.length + 1));
    assert.deepEqual(files.sort(), after, name);
    assert.equal(used, join(support, runs ? 'Panels' : 'Regular Staff'), name);
    assert.equal(locked, 0, name);
  }

  // The new app ID has no permissions. The app asks once for what the person allowed before.
  await withMac(async () => {
    let record = { notifications: 'changed', microphone: true };
    let access = 'not-determined', asked = 0;
    const lines = [];
    const load = () => loadBuilt('earlier_app.js', {
      dialog: { showMessageBox: async (_window, { detail }) => { lines.push(detail); return { response: 0 }; } },
      Notification: { isSupported: () => { asked++; return true; } },
      systemPreferences: {
        getUserDefault: () => record, setUserDefault: (_key, _type, value) => { record = value; },
        getMediaAccessStatus: () => access,
      },
    });
    const permissions = load();
    await permissions.askForNotificationsAgain();
    await permissions.askForNotificationsAgain();
    assert.equal(asked, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /new ID.*You had changed how they look or sound/s);
    assert.equal(permissions.screenRecordingReason(), undefined);
    await permissions.explainMicrophone();
    await permissions.explainMicrophone();
    assert.equal(lines.length, 2);
    // The empty record stays, so the old package does not write a new one.
    assert.deepEqual(record, {});
    record = { notifications: 'on', microphone: true, screen: true };
    access = 'granted';
    await permissions.askForNotificationsAgain();
    await permissions.explainMicrophone();
    assert.doesNotMatch(lines[2], /changed how/);
    assert.equal(lines.length, 3);
    assert.match(permissions.screenRecordingReason(), /new ID/);
  });
});

test('declining the offer continues without moving the app', async () => {
  await withMac(async () => {
    const native = host({ response: 1 });
    assert.equal(await loadInstallation(native)(), true);
    assert.equal(native.messages.length, 1);
    assert.equal(native.messages[0].buttons[native.messages[0].cancelId], 'Not Now');
    assert.equal(native.moves(), 0);
  });
});

test('accepting a successful native move stops startup in the old copy', async () => {
  await withMac(async () => {
    const native = host();
    assert.equal(await loadInstallation(native)(), false);
    assert.equal(native.moves(), 1);
    assert.equal(native.messages.length, 1);
  });
});

test('canceling native authorization continues without a second dialog', async () => {
  await withMac(async () => {
    const native = host({ move: () => false });
    assert.equal(await loadInstallation(native)(), true);
    assert.equal(native.moves(), 1);
    assert.equal(native.messages.length, 1);
  });
});

test('a failed native move explains the error and leaves the app usable', async () => {
  await withMac(async () => {
    const native = host({ move: () => { throw new Error('The destination is not writable.'); } });
    assert.equal(await loadInstallation(native)(), true);
    assert.equal(native.moves(), 1);
    assert.equal(native.messages.length, 2);
    assert.equal(native.messages[1].type, 'error');
    assert.match(native.messages[1].detail, /The destination is not writable\./);
    assert.match(native.messages[1].detail, /drag it into Applications/);
  });
});

test('a second launch brings back the original window without replacing its document', () => {
  const { EventEmitter } = require('node:events');
  const { handleWindowActivation } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'window_activation.js'));
  const app = new EventEmitter();
  let minimized = true, visible = false, focused = false, windowFocused = false, reopens = 0;
  app.focus = () => { focused = true; };
  let window = {
    isMinimized: () => minimized,
    restore: () => { minimized = false; },
    isVisible: () => visible,
    show: () => { visible = true; },
    focus: () => { windowFocused = visible && !minimized; },
  };
  handleWindowActivation(app, () => window, () => reopens++, 'darwin');
  app.emit('second-instance');
  assert.ok(focused && windowFocused);
  assert.equal(reopens, 0);
  window = null;
  app.emit('second-instance');
  assert.equal(reopens, 1);
});

test('a second Linux start opens a window again only when the system leaves it behind', t => {
  const { EventEmitter } = require('node:events');
  const { handleWindowActivation } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'window_activation.js'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = Object.assign(new EventEmitter(), { focus: () => {} });
  let focused = false, calls = [];
  const window = Object.fromEntries(['hide', 'maximize', 'show', 'focus', 'restore'].map(name => [name, () => { calls.push(name); }]));
  Object.assign(window, { isMinimized: () => false, isVisible: () => true, isDestroyed: () => false, isMaximized: () => true, isFocused: () => focused });
  handleWindowActivation(app, () => window, () => {}, 'linux');
  app.emit('second-instance');
  t.mock.timers.runAll();
  assert.deepEqual(calls, ['focus', 'hide', 'maximize', 'show', 'focus']);
  calls = [];
  focused = true;
  app.emit('second-instance');
  t.mock.timers.runAll();
  assert.deepEqual(calls, ['focus']);
});

// The lock names the computer. Real Electron 45 takes the lock of a dead app under any name, and
// refuses only when the app answers, so a start must never delete a lock.
function claim(t, { link, answers }) {
  const folder = mkdtempSync(join(tmpdir(), 'regular-staff-lock-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const lock = join(folder, 'SingletonLock');
  if (link) symlinkSync(link, lock);
  const electron = { app: { getPath: () => folder, requestSingleInstanceLock: () => answers.shift() } };
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'single_instance.js');
  const originalLoad = Module._load;
  Module._load = (request, ...rest) => request === 'electron' ? electron : originalLoad(request, ...rest);
  try {
    delete require.cache[path];
    const claimed = require(path).claimLinuxDataFolder();
    return { claimed, answers, link: lstatSync(lock, { throwIfNoEntry: false }) && readlinkSync(lock) };
  } finally { Module._load = originalLoad; }
}

test('a Linux data folder has one app, and only a real one stops the next start', t => {
  assert.equal(claim(t, { answers: [true] }).claimed, true);
  assert.equal(claim(t, { link: `${hostname()}-4242`, answers: [false] }).claimed, false);
  // The app runs, and the computer has a new name since.
  assert.deepEqual(claim(t, { link: 'old-name-4242', answers: [false, false] }), { claimed: false, answers: [false], link: 'old-name-4242' });
  assert.throws(() => claim(t, { answers: [false] }), /cannot use its data folder/);
});
