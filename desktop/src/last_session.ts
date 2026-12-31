// What the app keeps of the last session: the screen the window was on, kept here, and all
// that the screens keep in their own storage, such as saved data, drafts and waiting
// messages. Both belong to one server, which is kept with the screen: its permanent identity,
// and its address for a server that has none to compare.
import { APP_PROTOCOL, APP_SCHEME } from './app_address';
import { session, type BrowserWindow } from 'electron';
import { SCREENS_HOST } from './screens/configuration';
import { forgetConnectionLog } from './connection_log';
import { forgetNotifications } from './notifications';
import { serverAddress, storeServerAddress } from './server_address';
import { readJson, removeJson, writeJson } from './stored_json';

/** `move`: the highest move number that the server gave here. */
type LastSession = { server: string; id?: string | null; move?: number; hash: string };

// Read on first use: the data folder can change at start, before this is needed.
let last: LastSession | null = null;

function lastSession(): LastSession {
  last ??= readJson<LastSession>('last_session.json') ?? { server: '', hash: '' };
  return last;
}

/** The screens, at the place the person last left them. */
export function lastScreenUrl(): string {
  return `${APP_SCHEME}://${SCREENS_HOST}/${lastSession().hash}`;
}

/** Follow the screens' address, which changes in the hash, and save it when the window closes. */
export function rememberLastScreen(window: BrowserWindow): void {
  const follow = (url: string) => {
    const address = new URL(url);
    if (address.protocol === APP_PROTOCOL && address.host === SCREENS_HOST) lastSession().hash = address.hash;
  };
  window.webContents.on('did-navigate', (_event, url) => follow(url));
  window.webContents.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) follow(url); });
  window.on('close', () => {
    if (last) writeJson('last_session.json', last);
  });
}

/** After Remove: no server, and no screen to return to. */
export function forgetLastSession(): void {
  last = { server: '', hash: '' };
  removeJson('last_session.json');
}

/** Whether a last session names any server. Its file can be lost or damaged. */
export function lastSessionNamesServer(): boolean {
  return lastSession().server !== '';
}

/** The identity of the last session's server, or null when that server never gave one. */
export function lastSessionIdentity(): string | null {
  return lastSession().id ?? null;
}

/**
 * Whether the last session belongs to this server. The address decides only for a session whose
 * server never gave an identity. A server keeps its identity, so one without it is another server.
 */
export function lastSessionIsFor(server: string, id: string | null): boolean {
  const kept = lastSession();
  return kept.id ? kept.id === id : kept.server === server;
}

/** The file first. If the write fails, the session still names the old server here too. */
function storeLastSession(next: LastSession): void {
  writeJson('last_session.json', next);
  last = next;
}

/**
 * Make the last session belong to this server, and answer whether it did before. The same server
 * keeps it at a new address. Another server has other Tickets, so a session kept for a different
 * one is deleted first: the opened files, all that the screens keep, the native connection log
 * and the last screen. If the delete fails, this throws, and the session still names the old
 * server. Leave the screens first, because an open page can write its data back.
 */
export async function keepLastSessionFor(server: string, id: string | null): Promise<boolean> {
  if (lastSessionIsFor(server, id)) {
    const kept = lastSession();
    if (kept.server === server && (!id || kept.id === id)) return true;
    storeLastSession({ ...kept, server, id: id ?? kept.id });
    return true;
  }
  // The copies of opened files, which `clearStorageData` does not touch.
  await session.defaultSession.clearCache();
  // Every kind of storage. This also clears the window's session storage, which Electron has no name for.
  await session.defaultSession.clearStorageData({ origin: `${APP_SCHEME}://${SCREENS_HOST}` });
  forgetConnectionLog();
  forgetNotifications();
  storeLastSession({ server, id, hash: '' });
  return false;
}

/**
 * The last session's own server answered at this address, with this identity. A full disk must not
 * stop the app here: until the next start the identity stays known without the file.
 */
export function noteLastSessionServer(server: string, id: string | null, move = 0): void {
  const kept = lastSession();
  if (kept.server === server && (kept.id ?? null) === id && (kept.move ?? 0) >= move) return;
  last = { ...kept, server, id, ...(move > (kept.move ?? 0) && { move }) };
  try { writeJson('last_session.json', last); } catch { /* The next start compares again. */ }
}

/** The same server now answers at another address, so its session moves there whole. */
export function moveLastSession(server: string, move?: number): void {
  storeLastSession({ ...lastSession(), server, ...(move !== undefined && { move }) });
}

/** The highest move number of the last session's server that this Mac has seen. */
export function lastSessionMove(): number {
  return lastSession().move ?? 0;
}

/**
 * Store the address after the clean-up. If that fails, the app stays with the old server, so the
 * session belongs to it again, with the identity that it had: the next change clears, and a
 * restart keeps what the person wrote.
 */
export function storeNextServer(address: string, previousId: string | null, sameServer = false): void {
  const previous = serverAddress() ?? '';
  try {
    storeServerAddress(address, sameServer);
  } catch (error) {
    last = { ...lastSession(), server: previous, id: previousId };
    writeJson('last_session.json', last);
    throw error;
  }
}
