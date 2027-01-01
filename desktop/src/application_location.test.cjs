const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');
const { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { hostname, tmpdir } = require('node:os');
const Module = require('node:module');

function loadBuilt(file, electron) {
  const path = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, file);
  const originalLoad = Module._load;
  Module._load = function(request, parent, ...rest) {
    if (request === 'electron') return electron;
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
  const saved = ['Panels/server.json', 'Panels/Local Storage/text'];
  const moved = ['Regular Staff/Local Storage/text', 'Regular Staff/server.json'];
  const note = 'Regular Staff/moving-data-folder.json';
  const others = ['Panels/executor-typescript/data', 'Panels/executor/data', 'Panels/notes.txt', 'Panels/sample.json', 'Panels/work/.git'];
  const electron = ['Regular Staff/Cookies-journal', 'Regular Staff/Local State', 'Regular Staff/Local Storage/other'];
  const hash = 'a1'.repeat(32);
  const earlierNames = ['.updaterId', 'DIPS-wal', 'capture-keys.json', 'capture-permission.json', `confirmed-update-${hash}.json`,
    'desktop-update-aB3_x9/update.zip', `failures-${hash}.json`, `handled-update-${hash}.json`, 'screens/state.json', 'window.json.next'];
  const cases = {
    'a new computer': { before: [], after: [] },
    'the new folder exists and is empty': { before: saved, empty: 'Regular Staff', after: moved },
    'the new folder has only files of Electron': { before: [...saved, 'Panels/Cookies', ...electron], after: ['Regular Staff/Cookies', ...moved] },
    'the new folder has a file that Electron did not make': {
      before: [...saved, 'Regular Staff/notes.txt'], after: [...moved, 'Regular Staff/notes.txt'] },
    'an installed copy': { before: [...saved, 'Panels/.DS_Store'], after: moved },
    'names of every version': { before: earlierNames.map(name => `Panels/${name}`), after: earlierNames.map(name => `Regular Staff/${name}`) },
    'files that the app did not make': { before: [...saved, ...others], after: [...others, ...moved] },
    'only files that the app did not make': { before: others, after: others },
    'an old folder with no files of the app': { before: [...moved, 'Panels/.DS_Store'], after: moved },
    'a power cut': { before: [saved[0], moved[0], note], after: moved },
    'a power cut after the last file': { before: [...moved, note], after: moved },
    'an older copy that started again': { before: ['Panels/server.json', ...moved], after: ['Panels/server.json', ...moved] },
    'another start that finishes first': { before: saved, after: moved, otherStart: true },
    'an older copy that runs': { before: saved, after: saved, runs: true },
    'a file that cannot move at first': {
      before: [...saved, 'Panels/Session Storage/text'], after: ['Panels/Cookies-journal', 'Panels/Local Storage/other', ...moved, 'Regular Staff/Session Storage/text'],
      blocked: 'Panels/Session Storage', madeLater: ['Panels/Cookies-journal', 'Panels/Local Storage/other'] },
  };
  for (const [name, { before, after, empty = '', runs = false, otherStart = false, blocked, madeLater = [] }] of Object.entries(cases)) {
    const home = mkdtempSync(join(folder, 'home-'));
    const support = join(home, 'Library/Application Support');
    mkdirSync(join(support, empty), { recursive: true });
    const make = file => {
      mkdirSync(join(support, file, '..'), { recursive: true });
      writeFileSync(join(support, file), file === note ? JSON.stringify(['Local Storage', 'server.json']) : '');
    };
    before.forEach(make);
    let used, locked = 0;
    const app = {
      getPath: () => used,
      setPath: (_name, path) => { used = path; },
      requestSingleInstanceLock: () => {
        if (otherStart) for (const entry of ['server.json', 'Local Storage']) {
          mkdirSync(join(support, 'Regular Staff'), { recursive: true });
          renameSync(join(support, 'Panels', entry), join(support, 'Regular Staff', entry));
        }
        return !runs && Boolean(++locked);
      },
      releaseSingleInstanceLock: () => { locked--; },
    };
    const { moveDataFolder } = loadBuilt('data_folder.js', { app });
    if (blocked) {
      // The system refuses to move a folder that the account cannot write.
      chmodSync(join(support, blocked), 0o500);
      assert.throws(() => moveDataFolder(home), { code: 'EACCES' }, name);
      assert.equal(locked, 0, name);
      assert(!used.startsWith(support), 'Electron must write in neither folder while the app shows the error.');
      rmSync(used, { recursive: true });
      chmodSync(join(support, blocked), 0o700);
      madeLater.forEach(make);
    }
    assert.equal(moveDataFolder(home), !runs, name);
    const files = readdirSync(support, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(support.length + 1));
    assert.deepEqual(files.sort(), [...after].sort(), name);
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

  // The start waits for the copy of the saved data, so a window that never answers must not stop it for good.
  const { EventEmitter } = require('node:events');
  const never = new Promise(() => {}), settle = async () => { for (let turn = 0; turn < 20; turn++) await null; };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const userData = mkdtempSync(join(folder, 'saved-data-'));
  for (const stops of ['the load', 'the look', 'the copy', 'a crash']) for (const again of [true, false]) {
    rmSync(join(userData, 'saved-data-move.json'), { force: true });
    delete require.cache[join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'stored_json.js')];
    const questions = [], cleared = [], open = new Set();
    let broken = true;
    class BrowserWindow {
      constructor() {
        open.add(this);
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler() {},
          executeJavaScript: script => {
            if (broken && stops === 'a crash') this.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
            const answers = !broken || (stops === 'the copy' && script === 'isEmpty()');
            return answers ? Promise.resolve(false) : never;
          },
        });
      }
      loadURL() { return broken && stops === 'the load' ? never : Promise.resolve(); }
      destroy() { open.delete(this); }
    }
    const { moveSavedData } = loadBuilt('saved_data_move.js', {
      app: { getPath: () => userData }, BrowserWindow,
      dialog: { showMessageBox: async options => { questions.push(options); broken = false; return { response: again ? 0 : 1 }; } },
      session: { defaultSession: { clearStorageData: async ({ origin }) => { cleared.push(origin); }, flushStorageData() {} } },
    });
    let opened = false;
    const start = moveSavedData().then(() => { opened = true; });
    await settle();
    if (stops !== 'a crash') {
      t.mock.timers.tick(4 * 60_000);
      await settle();
      assert.equal(questions.length, 0, 'a large storage needs time');
      t.mock.timers.tick(60_000);
    }
    await settle();
    assert.deepEqual(questions.map(({ buttons }) => buttons), [['Try Again', 'Open Without Them']], stops);
    t.mock.timers.tick(1_000);
    await settle();
    assert(opened, stops);
    await start;
    assert.equal(open.size, 0, 'no hidden window stays');
    assert.equal(cleared.includes('panels://app'), again, 'the earlier storage goes only after a complete copy');
  }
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
