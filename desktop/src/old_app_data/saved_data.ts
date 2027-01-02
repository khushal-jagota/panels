// The screens keep text, files and settings in the browser storage of their address. The address
// had another scheme before, so the first start of this version copies the storage to the new one.
import { app, BrowserWindow, dialog, session } from 'electron';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { APP_SCHEME } from '../app_address';
import { SCREENS_HOST } from '../screens/configuration';
import { readJson, writeJson } from '../stored_json';
import { OLD_APP_SCHEME } from './names';

const FROM = `${OLD_APP_SCHEME}://${SCREENS_HOST}`;
const TO = `${APP_SCHEME}://${SCREENS_HOST}`;
/** `copied`: the new address has everything, and the storage of the old one can go. */
const STATE = 'saved-data-move.json';
export const SAVED_DATA_PATH = '/saved-data-move';
/** Without a limit, a window that never answers keeps the app closed for good. */
const COPY_LIMIT_MINUTES = 5;

const FINISHED = `const finished = request => new Promise((done, fail) => {
  request.onsuccess = () => done(request.result);
  request.onerror = request.onblocked = () => fail(request.error ?? new Error('The database is in use.'));
});`;
/** Only the browser itself can copy files in a database, so the pages hand over the objects. */
const READ = `${FINISHED}
async function read() {
  const databases = [];
  for (const { name, version } of await indexedDB.databases()) {
    const database = await finished(indexedDB.open(name, version));
    const stores = [];
    for (const storeName of database.objectStoreNames) {
      const store = database.transaction(storeName).objectStore(storeName);
      const [keys, values] = await Promise.all([finished(store.getAllKeys()), finished(store.getAll())]);
      stores.push({ name: storeName, options: { keyPath: store.keyPath, autoIncrement: store.autoIncrement }, keys, values,
        indexes: Array.from(store.indexNames, index => store.index(index)).map(({ name, keyPath, unique, multiEntry }) => ({ name, keyPath, unique, multiEntry })) });
    }
    database.close();
    databases.push({ name, version, stores });
  }
  return { texts: { ...localStorage }, databases };
}
const isEmpty = async () => localStorage.length === 0 && (await indexedDB.databases()).length === 0;
const copy = () => new Promise((done, fail) => {
  addEventListener('message', event => {
    if (event.origin !== '${TO}') return;
    if (event.data === 'ready') read().then(data => event.source.postMessage(data, '${TO}')).catch(fail);
    else if (event.data === 'saved') done();
    else fail(new Error(event.data));
  });
  open('${TO}${SAVED_DATA_PATH}');
});`;
const WRITE = `${FINISHED}
async function write({ texts, databases }) {
  for (const [name, text] of Object.entries(texts)) localStorage.setItem(name, text);
  for (const { name, version, stores } of databases) {
    const opening = indexedDB.open(name, version);
    opening.onupgradeneeded = () => {
      for (const { name, options, indexes } of stores) {
        const store = opening.result.createObjectStore(name, options);
        for (const index of indexes) store.createIndex(index.name, index.keyPath, index);
      }
    };
    const database = await finished(opening);
    for (const { name, options, keys, values } of stores) {
      const change = database.transaction(name, 'readwrite', { durability: 'strict' });
      values.forEach((value, index) => change.objectStore(name).put(value, ...(options.keyPath === null ? [keys[index]] : [])));
      await new Promise((done, fail) => { change.oncomplete = done; change.onabort = () => fail(change.error); });
    }
    database.close();
  }
}
addEventListener('message', event => {
  if (event.origin !== '${FROM}') return;
  write(event.data).then(() => 'saved', error => String(error)).then(answer => event.source.postMessage(answer, '${FROM}'));
});
opener.postMessage('ready', '${FROM}');`;

/** The page of each address. Only the two hidden windows below open them. */
export function savedDataPage(protocol: string): Response {
  const script = protocol === `${OLD_APP_SCHEME}:` ? READ : WRITE;
  return new Response(`<!doctype html><script>${script}</script>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "frame-ancestors 'none'" },
  });
}

async function copySavedData(): Promise<void> {
  const windows: BrowserWindow[] = [];
  let stop!: (error: Error) => void;
  const stopped = new Promise<never>((_done, fail) => { stop = fail; });
  const limit = setTimeout(() => stop(new Error(`The copy did not end in ${COPY_LIMIT_MINUTES} minutes.`)), COPY_LIMIT_MINUTES * 60_000);
  const watch = (window: BrowserWindow) => {
    windows.push(window);
    window.webContents.on('render-process-gone', (_event, { reason }) => stop(new Error(`A part of the app stopped: ${reason}.`)));
    window.webContents.on('did-fail-load', (_event, _code, description) => stop(new Error(`A part of the app did not open: ${description}.`)));
  };
  const copied = async () => {
    const source = new BrowserWindow({ show: false });
    watch(source);
    source.webContents.setWindowOpenHandler(({ url }) => url === TO + SAVED_DATA_PATH
      ? { action: 'allow', overrideBrowserWindowOptions: { show: false } } : { action: 'deny' });
    source.webContents.on('did-create-window', watch);
    await source.loadURL(FROM + SAVED_DATA_PATH);
    // After the move, this storage is empty. The new address then has the only copy, also if the state file is lost.
    if (await source.webContents.executeJavaScript('isEmpty()')) return;
    // An earlier start can have copied a part.
    await session.defaultSession.clearStorageData({ origin: TO });
    await source.webContents.executeJavaScript('copy()', true);
  };
  try { await Promise.race([copied(), stopped]); }
  finally {
    clearTimeout(limit);
    for (const window of windows) window.destroy();
  }
  // Chromium writes local storage a moment after the page does, and gives no sign of the end.
  session.defaultSession.flushStorageData();
  await delay(1_000);
}

/** Call before the app is ready, because Chromium then makes these folders on every computer. */
export function noteSavedData(): void {
  const folder = app.getPath('userData');
  if (['Local Storage', 'IndexedDB'].some(name => existsSync(join(folder, name)))) return;
  try { writeJson(STATE, 'moved'); } catch { /* Then the start copies an empty storage. */ }
}

/** Call before the first screen opens. */
export async function moveSavedData(): Promise<void> {
  let state = readJson<'copied' | 'moved'>(STATE);
  if (state === 'moved') return;
  while (state !== 'copied') try {
    await copySavedData();
    writeJson(STATE, state = 'copied');
  } catch (error) {
    console.error('Saved data move:', error);
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: 'Regular Staff could not bring over your unsent text and settings.',
      detail: `They stay on this computer. ${error instanceof Error ? error.message : String(error)}`,
      buttons: ['Try Again', 'Open Without Them'],
      defaultId: 0,
      noLink: true,
    });
    if (response !== 0) return writeJson(STATE, 'moved');
  }
  await session.defaultSession.clearStorageData({ origin: FROM });
  writeJson(STATE, 'moved');
}
