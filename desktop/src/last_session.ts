// What the app keeps of the last session: the screen the window was on, kept here, and all
// that the screens keep in their own storage, such as saved data, drafts and waiting
// messages. Both belong to one server, which is kept with the screen.
import { session, type BrowserWindow } from 'electron';
import { SCREENS_HOST, SCREENS_URL } from './app_scheme';
import { forgetConnectionLog } from './connection_log';
import { serverAddress, storeServerAddress } from './server_address';
import { readJson, removeJson, writeJson } from './stored_json';

type LastSession = { server: string; hash: string };

// Read on first use: the data folder can change at start, before this is needed.
let last: LastSession | null = null;

function lastSession(): LastSession {
  last ??= readJson<LastSession>('last_session.json') ?? { server: '', hash: '' };
  return last;
}

/** The screens, at the place the person last left them. */
export function lastScreenUrl(): string {
  return `${SCREENS_URL}${lastSession().hash}`;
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

/**
 * Make the last session belong to this server. Another server has other Tickets, so a
 * session kept for a different one is deleted first: all that the screens keep, the native
 * connection log and the last screen. If the delete fails, this throws, and the session still
 * names the old server. Leave the screens first, because an open page can write its data back.
 */
export async function keepLastSessionFor(server: string): Promise<void> {
  if (lastSession().server === server) return;
  // Every kind of storage. This also clears the window's session storage, which Electron has no name for.
  await session.defaultSession.clearStorageData({ origin: `panels://${SCREENS_HOST}` });
  forgetConnectionLog();
  // The file first. If the write fails, the session still names the old server here too.
  const next = { server, hash: '' };
  writeJson('last_session.json', next);
  last = next;
}

/**
 * Store the address after the clean-up. If that fails, the app stays with the old server, so the
 * session belongs to it again: the next change clears, and a restart keeps what the person wrote.
 */
export function storeNextServer(address: string): void {
  const previous = serverAddress() ?? '';
  try {
    storeServerAddress(address);
  } catch (error) {
    last = { server: previous, hash: '' };
    writeJson('last_session.json', last);
    throw error;
  }
}
