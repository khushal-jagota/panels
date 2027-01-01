import { APP_PROTOCOL } from './app_address';

export const USER_ACTION_WINDOW_MS = 1000;

export const USER_ACTION_INPUTS = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown']);

/**
 * Link schemes that Regular Staff never opens. They reach a file, a network share, a remote
 * desktop, a remote document, a terminal, a program launcher or the browser's own internals.
 * Each can run something on the Mac from a page.
 */
export const REFUSED_LINK_SCHEMES: ReadonlySet<string> = new Set([
  'file:', 'smb:', 'afp:', 'nfs:', 'cifs:', 'ftp:', 'ftps:', 'sftp:', 'webdav:', 'webdavs:', 'dav:', 'davs:',
  'ssh:', 'telnet:', 'rlogin:', 'tn3270:', 'vnc:', 'rdp:', 'ms-rd:', 'x-man-page:',
  'jnlp:', 'jnlps:', 'itms-services:', 'applescript:', 'help:', 'search-ms:', 'ms-msdt:',
  'ms-officecmd:', 'ms-appinstaller:', 'ms-settings:',
  'ms-word:', 'ms-excel:', 'ms-powerpoint:', 'ms-visio:', 'ms-access:', 'ms-project:', 'ms-publisher:',
  'ms-onenote:', 'onenote:', 'ms-spd:', 'ms-infopath:',
  'javascript:', 'data:', 'blob:', 'about:', 'chrome:', 'devtools:', 'view-source:',
]);

export type LinkRoute =
  | { kind: 'screen'; url: string }
  | { kind: 'browser'; url: string }
  | { kind: 'app'; url: string }
  | { kind: 'ignore' }
  | { kind: 'refuse'; reason: string };

export function isScreenEntryPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/index.html';
}

export function routeLink(
  link: string,
  context: {
    serverAddress: string | null;
    screensUrl: string;
    userJustActed: boolean;
  },
): LinkRoute {
  let url: URL;
  // An old message can hold a link with the earlier scheme.
  try { url = new URL(link.replace(/^panels:(?=\/\/)/i, APP_PROTOCOL)); } catch { return { kind: 'refuse', reason: 'It is not a valid address.' }; }
  const screens = new URL(context.screensUrl);
  const address = context.serverAddress;
  const ownServer = address !== null && url.protocol !== 'mailto:' && url.origin === new URL(address).origin;
  const ownScreens = url.protocol === screens.protocol && url.host === screens.host;
  if ((ownServer || ownScreens) && isScreenEntryPath(url.pathname)) {
    return { kind: 'screen', url: `${screens.protocol}//${screens.host}${url.pathname}${url.search}${url.hash}` };
  }
  if (['http:', 'https:', 'mailto:'].includes(url.protocol)) return { kind: 'browser', url: url.href };
  if (ownScreens && address) {
    return { kind: 'browser', url: `${address}${url.pathname}${url.search}${url.hash}` };
  }
  if (url.protocol === screens.protocol || REFUSED_LINK_SCHEMES.has(url.protocol)) {
    return { kind: 'refuse', reason: 'Regular Staff does not open links to files, network shares, remote access, program launchers or its own internal pages.' };
  }
  // Khushal chose that an app link (slack:, zoommtg:, vscode:) opens its app directly, but only
  // when the person clicked it.
  return context.userJustActed ? { kind: 'app', url: url.href } : { kind: 'ignore' };
}

export function userJustActed(lastUserActionAt: number, now: number): boolean {
  return lastUserActionAt > 0 && now - lastUserActionAt >= 0 && now - lastUserActionAt <= USER_ACTION_WINDOW_MS;
}
