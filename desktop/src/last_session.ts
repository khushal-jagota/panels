// What the app keeps of the last session: the screen the window was on, kept here, and all
// that the screens keep in their own storage, such as saved data, drafts and waiting
// messages. Both belong to one server, which is kept with the screen: its permanent identity,
// and its address for a server that has none to compare.
import { session, type BrowserWindow } from 'electron';
import { SCREENS_HOST } from './screens/configuration';
import { forgetConnectionLog } from './connection_log';
import { forgetNotifications } from './notifications';
import { readJson, removeJson, writeJson } from './stored_json';

type LastSession = { server: string; id?: string | null; hash: string };

// Read on first use: the data folder can change at start, before this is needed.
let last: LastSession | null = null;

function lastSession(): LastSession {
  last ??= readJson<LastSession>('last_session.json') ?? { server: '', hash: '' };
  return last;
}

/** The screens, at the place the person last left them. */
export function lastScreenUrl(): string {
  return `panels://${SCREENS_HOST}/${lastSession().hash}`;
}

/** Follow the screens' address, which changes in the hash, and save it when the window closes. */
export function rememberLastScreen(window: BrowserWindow): void {
  const follow = (url: string) => {
    const address = new URL(url);
    if (address.protocol === 'panels:' && address.host === SCREENS_HOST) lastSession().hash = address.hash;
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

/** Whether the last session's server has said who it is. */
export function lastSessionHasIdentity(): boolean {
  return Boolean(lastSession().id);
}

/** Whether the last session belongs to this server. Without both identities, the address decides. */
export function lastSessionIsFor(server: string, id: string | null): boolean {
  const kept = lastSession();
  return kept.id && id ? kept.id === id : kept.server === server;
}

/**
 * Make the last session belong to this server, and answer whether it did before. The same server
 * keeps it at a new address. Another server has other Tickets, so a session kept for a different
 * one is deleted first: all that the screens keep, the native connection log and the last
 * screen. If the delete fails, this throws, and the session still names the old server. Leave
 * the screens first, because an open page can write its data back.
 */
export async function keepLastSessionFor(server: string, id: string | null): Promise<boolean> {
  if (lastSessionIsFor(server, id)) {
    const kept = lastSession();
    if (kept.server === server && (!id || kept.id === id)) return true;
    last = { ...kept, server, id: id ?? kept.id };
    writeJson('last_session.json', last);
    return true;
  }
  // Every kind of storage. This also clears the window's session storage, which Electron has no name for.
  await session.defaultSession.clearStorageData({ origin: `panels://${SCREENS_HOST}` });
  forgetConnectionLog();
  forgetNotifications();
  last = { server, id, hash: '' };
  writeJson('last_session.json', last);
  return false;
}

/** The same server now answers at another address, so its session moves there whole. */
export function moveLastSession(server: string): void {
  lastSession().server = server;
  writeJson('last_session.json', lastSession());
}
