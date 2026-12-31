// Run: npm --prefix desktop run test:held-picture
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');

class View {
  setVisible() {}
  setBounds() {}
  webContents = { loadURL: async () => {}, executeJavaScript: async () => {}, close() {} };
}
const electron = {
  WebContentsView: View, nativeTheme: {}, net: {}, session: {}, app: { getPath: () => '', getAppPath: () => '', getVersion: () => '' },
  protocol: { registerSchemesAsPrivileged() {}, handle() {} }, BrowserWindow: class {}, ipcMain: {}, shell: {}, dialog: {},
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? electron : load(name, ...rest));
const { holdOfficePicture } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'held_picture.js'));

function officeWindow(newPageShows) {
  const page = Object.assign(new EventEmitter(), { focused: 0, focus() { page.focused += 1; } });
  page.executeJavaScript = async (script) => (script.startsWith('!!') && !script.includes('||') ? true : newPageShows());
  page.capturePage = async () => ({ isEmpty: () => false, toDataURL: () => 'data:,' });
  const covers = new Set();
  return Object.assign(new EventEmitter(), {
    webContents: page, covers, isVisible: () => true, isMinimized: () => false, isDestroyed: () => false, isFocused: () => true,
    getContentBounds: () => ({ width: 900, height: 700 }),
    contentView: { addChildView: (view) => covers.add(view), removeChildView: (view) => covers.delete(view) },
  });
}
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await null; };

// Risk: a new page that fails or never shows leaves the person behind a picture that takes every click.
test('the picture goes when the new page shows, when it fails, at the limit, and when no page loads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  let shows = false;
  const good = officeWindow(() => shows);
  await holdOfficePicture(good);
  good.webContents.emit('did-navigate', {}, 'regularstaff://app/');
  await settle();
  assert.equal(good.covers.size, 1);
  shows = true;
  t.mock.timers.tick(50);
  await settle();
  assert.equal(good.covers.size, 0);

  const failed = officeWindow(() => false);
  await holdOfficePicture(failed);
  failed.webContents.emit('did-fail-load', {}, -3, '', '', true);
  assert.equal(failed.covers.size, 1);
  failed.webContents.emit('did-fail-load', {}, -6, '', '', true);
  assert.equal(failed.covers.size, 0);

  const silent = officeWindow(() => false);
  await holdOfficePicture(silent);
  silent.webContents.emit('did-navigate', {}, 'regularstaff://app/');
  t.mock.timers.tick(5_000);
  assert.equal(silent.covers.size, 0);
  assert.equal(silent.webContents.focused, 1);

  const abandoned = officeWindow(() => false);
  (await holdOfficePicture(abandoned))();
  assert.equal(abandoned.covers.size, 0);
});
