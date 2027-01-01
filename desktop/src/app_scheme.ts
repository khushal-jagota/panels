// The app's own scheme. `${APP_SCHEME}://app` holds the screens, `${APP_SCHEME}://setup` the address page.
//
// The screens use relative paths, as they do when the server serves them. This handler
// serves the bundle that ships inside the app and forwards `/api` and `/files` to the one
// server address. The screens never need that address. Requests reach the server from the
// native side with no Origin header.
import { APP_PROTOCOL, APP_SCHEME, EARLIER_APP_SCHEME } from './app_address';
import { SAVED_DATA_PATH, savedDataPage } from './saved_data_move';
import { words } from './this_computer/system';
import { app, net, protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { namedServer } from './home_api';
import { lastSessionIdentity } from './last_session';
import { serverAddress, serverScope } from './server_address';
import type { Comparison } from './server_change';
import { workspace } from './failures/report';
import { desktopIdentityHeaders } from './client_identity';
import { DESKTOP_UPDATE_HOST } from './updates/configuration';
import { SCREENS_HOST } from './screens/configuration';
import type { ScreenPresentation } from './screens/contracts';

// Node gives a URL of a custom scheme the origin "null", so pages are told apart by host.
export { SCREENS_HOST };
export const ADDRESS_PAGE_HOST = 'setup';
export const SCREEN_RECOVERY_HOST = 'recovery';
export const SCREEN_RECOVERY_URL = `${APP_SCHEME}://${SCREEN_RECOVERY_HOST}/`;
/** Fills the first Linux window while the app prepares, and says so when that is slow. */
export const OPENING_HOST = 'opening';
export const OPENING_URL = `${APP_SCHEME}://${OPENING_HOST}/`;
export const SCREENS_URL = `${APP_SCHEME}://${SCREENS_HOST}/`;
export const ADDRESS_PAGE_URL = `${APP_SCHEME}://${ADDRESS_PAGE_HOST}/`;

export const PACKED = join(__dirname, 'packed');
let presentation: ScreenPresentation = { root: PACKED, appSha: null, serverUpdate: false, screenRecovery: null };
export function selectScreenPresentation(value: ScreenPresentation): void { presentation = value; }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/vnd.microsoft.icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};

// Chromium adds these for the hop to the app scheme, and `net.fetch` sets its own.
const REQUEST_HEADERS_NOT_FORWARDED = ['host', 'origin', 'referer', 'connection', 'content-length'];
// `net.fetch` decodes encoded bodies. Only those responses lose their original length;
// unchanged media needs its byte length so Chromium can seek through the app scheme.

/** The most disk space that Electron's store may use for opened files. It removes old ones itself. */
const KEPT_FILES_BYTES = 500 * 1024 * 1024;

/** Call before the app is ready. */
export function registerAppScheme(): void {
  app.commandLine.appendSwitch('disk-cache-size', String(KEPT_FILES_BYTES));
  protocol.registerSchemesAsPrivileged([APP_SCHEME, EARLIER_APP_SCHEME].map(scheme => ({
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  })));
}

/**
 * Whether the last session belongs to the server at the held address. No request goes out before
 * that is known, because the screens can send one server's drafts and waiting messages. A read
 * still goes to a server that does not say who it is: its answer tells the page why. An update
 * action also goes to a home that needs a newer app, and that home decides which ones it takes.
 */
export interface ServerComparison {
  compare(): Promise<Comparison>;
  /** The server stopped answering, so compare again before the next request. */
  lost(): void;
}
let server: ServerComparison = { compare: async () => 'same', lost: () => {} };

/** Call once the app is ready. */
export function handleAppScheme(comparison: ServerComparison): void {
  server = comparison;
  // An older home writes the films and pictures of a page with the earlier scheme.
  protocol.handle(EARLIER_APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== SCREENS_HOST) return notFound();
    if (url.pathname === SAVED_DATA_PATH) return savedDataPage(url.protocol);
    return /^\/files\/page-(films|pictures)\//.test(url.pathname) ? forward(request, url) : notFound();
  });
  protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host === SCREENS_HOST) {
      if (url.pathname === SAVED_DATA_PATH) return savedDataPage(url.protocol);
      if (isForwarded(url)) return forward(request, url);
      if (presentation.serverUpdate) return packedFile(url.pathname, serverUpdateFile);
      return packedFile(url.pathname, screensFile, presentation.root, presentation.appSha);
    }
    if (url.host === DESKTOP_UPDATE_HOST || url.host === 'capture') return packedFile(url.pathname, screensFile, PACKED, null, true);
    if (url.host === SCREEN_RECOVERY_HOST) return packedFile(url.pathname, screenRecoveryFile);
    if (url.host === OPENING_HOST) return packedFile(url.pathname, openingFile);
    if (url.host === ADDRESS_PAGE_HOST) return packedFile(url.pathname, screensFile);
    return notFound();
  });
  refuseWritesFromOtherSites();
  connectToOlderHomes();
}

function isForwarded(url: URL): boolean {
  return /^\/(api|files)(\/|$)/.test(url.pathname);
}

/**
 * An older home refuses a live connection from an address that it does not know, and no home answers
 * requests on a connection with no address. Every home knows the earlier one. A sealed frame keeps
 * its own address, `null`.
 */
function connectToOlderHomes(): void {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://*/*', 'wss://*/*'] }, ({ requestHeaders }, callback) => {
    if (requestHeaders.Origin === `${APP_SCHEME}://${SCREENS_HOST}`) requestHeaders.Origin = `${EARLIER_APP_SCHEME}://${SCREENS_HOST}`;
    callback({ requestHeaders });
  });
}

/**
 * Requests from artifact frames carry no Origin header, so writes from frames outside
 * regularstaff://app must be cancelled here.
 */
function refuseWritesFromOtherSites(): void {
  session.defaultSession.webRequest.onBeforeRequest({ urls: [APP_SCHEME, EARLIER_APP_SCHEME].map(scheme => `${scheme}://${SCREENS_HOST}/*`) }, (details, callback) => {
    const path = new URL(details.url).pathname;
    if (path.startsWith('/files/page-pictures/'))
      return callback({ cancel: details.method !== 'GET' || details.resourceType !== 'image' });
    if (path.startsWith('/files/page-films/'))
      return callback({ cancel: details.method !== 'GET' || details.resourceType !== 'media' });
    const write = details.method !== 'GET' && details.method !== 'HEAD';
    const fromTheApp = details.frame?.origin === `${APP_SCHEME}://${SCREENS_HOST}`;
    if (fromTheApp && details.frame?.parent === null && new URL(details.url).pathname.startsWith('/api/'))
      workspace?.request(details.id);
    callback({ cancel: write && !fromTheApp && isForwarded(new URL(details.url)) });
  });
  // Only completed requests from this navigation count. A native probe, headers
  // alone or a reply from a previous document cannot prove workspace contact.
  const api = { urls: [`${APP_SCHEME}://${SCREENS_HOST}/api/*`] };
  session.defaultSession.webRequest.onCompleted(api, details => {
    workspace?.complete(details.id, details.statusCode >= 200 && details.statusCode < 300);
  });
  session.defaultSession.webRequest.onErrorOccurred(api, details => {
    workspace?.complete(details.id, false);
  });
}

/**
 * The home's address and trusted login, which only the app's own sharing steps set. An artifact
 * runs at the screens' origin, so the forward cannot tell its write from the screens' own, and
 * the screens never write this. The server decodes a path before it matches it, so do the same.
 */
export function isForTheAppAlone(pathname: string): boolean {
  let path: string;
  try { path = decodeURIComponent(pathname); } catch { return true; }
  return /^\/api\/machines\/home-address(\/|$)/i.test(path.replace(/\/{2,}/g, '/'));
}

function screensFile(pathname: string): string | null {
  if (pathname === '/' || pathname === '/index.html') return 'web/dist/index.html';
  if (pathname.startsWith('/_app/')) return `web/dist/${pathname.slice('/_app/'.length)}`;
  if (pathname.startsWith('/assets/') || pathname.startsWith('/static/')) return pathname.slice(1);
  return null;
}

function screenRecoveryFile(pathname: string): string | null {
  if (pathname === '/' || pathname === '/index.html') return 'screen_recovery_page/index.html';
  if (pathname === '/recovery.js') return 'screen_recovery_page/recovery.js';
  if (pathname === '/recovery.css') return 'screen_recovery_page/recovery.css';
  if (pathname === '/assets/tokens.css' || pathname === '/assets/app.css'
    || pathname === '/assets/fonts/InterVariable.woff2') return pathname.slice(1);
  return null;
}

function openingFile(pathname: string): string | null {
  if (pathname === '/') return 'screen_recovery_page/opening.html';
  if (pathname === '/opening.js') return 'screen_recovery_page/opening.js';
  return pathname === '/index.html' || pathname === '/recovery.js' ? null : screenRecoveryFile(pathname);
}

function serverUpdateFile(pathname: string): string | null {
  if (pathname === '/' || pathname === '/index.html') return 'server_update_page/index.html';
  if (pathname === '/server-update.js') return 'server_update_page/server-update.js';
  if (pathname === '/server-update.css') return 'server_update_page/server-update.css';
  if (pathname === '/assets/tokens.css' || pathname === '/assets/app.css'
    || pathname === '/assets/fonts/InterVariable.woff2' || pathname === '/static/icon-192.png') return pathname.slice(1);
  return null;
}

/** Serve one file of the packed bundle. A path that climbs, even encoded, is refused. */
async function packedFile(pathname: string, choose: (decoded: string) => string | null, root = PACKED, appSha: string | null = null, forbidFrames = false): Promise<Response> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return notFound();
  }
  if (decoded.includes('\\') || decoded.split('/').includes('..')) return notFound();
  const relative = choose(decoded);
  if (relative === null) return notFound();
  const file = normalize(join(root, relative));
  if (!file.startsWith(root + sep)) return notFound();
  try {
    let body = await readFile(file);
    // The screens of an older home know only the earlier scheme.
    if (root !== PACKED && /\.(js|html)$/.test(file))
      body = Buffer.from(body.toString('utf8').replaceAll(`"${EARLIER_APP_SCHEME}:"`, `"${APP_PROTOCOL}"`)
        .replaceAll(`"${EARLIER_APP_SCHEME}://`, `"${APP_SCHEME}://`));
    if (relative === 'web/dist/index.html' && appSha) {
      const escaped = appSha.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!);
      // The screens use it only to name what they save for this server.
      const address = (serverScope() ?? "").replace(/[&<>"']/g, value => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[value]!);
      body = Buffer.from(body.toString('utf8').replace('</head>', ['regular-staff', 'panels'].map(name =>
        `<meta name="${name}-app-sha" content="${escaped}"><meta name="${name}-server-address" content="${address}">`).join('') + '</head>'));
    }
    return new Response(body, {
      headers: {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        ...(forbidFrames ? { 'content-security-policy': "frame-ancestors 'none'" } : {}),
      },
    });
  } catch {
    return notFound();
  }
}

/**
 * An unreachable server must answer with a network error, because the page reads an HTTP error as
 * the server having answered.
 */
export async function forward(request: Request, url: URL): Promise<Response> {
  const write = request.method !== 'GET' && request.method !== 'HEAD';
  const compared = await server.compare();
  if (compared === 'away' || compared === 'replaced') return Response.error();
  const address = serverAddress();
  if (address === null) return Response.error();
  // An `http:` address reads a path differently from a `regularstaff:` one, for example `\` as `/`.
  // So check the address that goes out, not the one that came in.
  const target = new URL(`${address}${url.pathname}${url.search}`);
  if (write && isForTheAppAlone(target.pathname))
    return Response.json({ error: { code: 'agent_forbidden', message: `Only the ${words.app} app itself can set the home address`, detail: {} } }, { status: 403 });
  const updateAction = compared === 'update_needed' && target.pathname.startsWith('/api/updates/');
  if (write && compared !== 'same' && !updateAction) return Response.error();
  const headers = new Headers(request.headers);
  for (const name of REQUEST_HEADERS_NOT_FORWARDED) headers.delete(name);
  for (const [name, value] of Object.entries(desktopIdentityHeaders())) headers.set(name, value);
  // `net.fetch` follows redirects itself. The server's only redirects under `/api` add or
  // drop a trailing slash on the same server.
  const kept = compared === 'same' && isKept(request, target);
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method, headers, signal: request.signal,
    cache: kept ? 'no-cache' : 'no-store',
  };
  if (write) {
    init.body = request.body;
    init.duplex = 'half';
  }
  let response: Response;
  try {
    response = await net.fetch(target.href, init);
  } catch {
    if (!request.signal.aborted) server.lost();
    return Response.error();
  }
  // Electron drops a copy at 403, 404 and 410, but keeps it at 401 and cannot drop only one.
  if (kept && response.status === 401) await session.defaultSession.clearCache();
  // Tailscale answers so for a home that is down.
  if ([502, 503, 504].includes(response.status)) server.lost();
  // A server that moved saved nothing. To the page it is a lost server, so the page keeps its work
  // and asks again. The comparison finds the new address in the meantime.
  if (response.status === 503 && namedServer(response)?.state === 'moved') {
    void response.body?.cancel().catch(() => undefined);
    void server.compare();
    return Response.error();
  }
  // A new Response object loses Electron's native relay, which cancels the stream when the page
  // closes it.
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.trim().toLowerCase() !== 'identity')
    response.headers.delete('content-length');
  response.headers.delete('content-encoding');
  return response;
}

/**
 * Whether Electron's own store keeps this answer. `no-cache` asks the server on each open, and
 * uses the copy only when the server says that the file did not change. The store files a copy
 * under the address, and a change of server or Remove clears it. A home without an identity
 * keeps nothing, because another home at its address looks the same. A part of a file, such as
 * a video's, loads each time.
 */
function isKept(request: Request, target: URL): boolean {
  return request.method === 'GET' && target.pathname.startsWith('/files/')
    && !request.headers.has('range') && lastSessionIdentity() !== null;
}

function notFound(): Response {
  return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
}
