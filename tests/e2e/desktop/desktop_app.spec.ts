/**
 * The desktop app against a real server.
 *
 * The app serves the screens from its own scheme and forwards their requests to the one
 * server it holds. Only a real Electron app and a live server together can prove that
 * forward: reads, writes, the live change stream, and a network error, not an HTTP error,
 * when the server is gone. The same run proves the shell's own rules: links that leave the
 * app go to the browser, the bridge refuses the screens, and the address and the window
 * place survive a restart. Only real restarts can prove the last session: the screens'
 * storage on the app's own scheme survives them, and a server change drops it.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Page } from '@playwright/test';
import { REPO_ROOT, WAIT_MS, api, decide, captureSuccess, cli, expect, proposeAsWorker, stopServer, test, withDatabase } from '../support/fixtures.ts';
import type { ServerHandle } from '../support/server.ts';
import { connectThisMac, launchDesktopApp, leaveHello, openAddressForm, waitForScreens, type DesktopApp } from '../support/desktop.ts';
import { createTicketConversation, post } from '../support/conversation.ts';
import { createVideoFixture } from '../support/video.ts';

type NativeRequest = { id: number; url: string; ended: boolean };
type ForwardedRequest = { path: string; method: string; identity: string | null; origin: string | null };

const WORKSPACE = 'section[data-screen="workspace"]';

// The screen snapshot checks real files. Keep builds under TMPDIR, then give each
// server the same private, immutable copy of those files for this test run.
let desktopScreensRoot: string;
test.beforeAll(() => {
  desktopScreensRoot = mkdtempSync(join(tmpdir(), 'desktop-test-screens-'));
  for (const path of ['web/dist', 'assets', 'static'])
    cpSync(realpathSync(join(REPO_ROOT, path)), join(desktopScreensRoot, path), { recursive: true });
});
test.afterAll(() => { rmSync(desktopScreensRoot, { recursive: true, force: true }); });
test.use({
  server: async ({ serverFactory }, use) => use(await serverFactory({ appRoot: desktopScreensRoot })),
  railServer: async ({ serverFactory }, use) => use(await serverFactory({ appRoot: desktopScreensRoot, host: 'test_host', databaseName: 'rail-proof.db' })),
});


async function closedAddress(): Promise<string> {
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const { port } = listener.address() as { port: number };
  await new Promise<void>((done) => listener.close(() => done()));
  return `http://127.0.0.1:${port}`;
}

function newTicket(title: string) {
  return { worker_type: 'coding', title, brief: 'Agreed brief.', manager: { kind: 'chief', id: 'chief' } };
}

async function pageUrl(page: Page): Promise<string> {
  return page.evaluate(() => location.href);
}

async function savedSession(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('panels-saved-session', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('saved');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const store = db.transaction('saved').objectStore('saved');
          const metaReq = store.get('meta');
          metaReq.onerror = () => { db.close(); reject(metaReq.error); };
          metaReq.onsuccess = () => {
            const meta = metaReq.result as { build?: string; queryHashes?: string[] } | undefined;
            if (!meta || typeof meta.build !== 'string' || !Array.isArray(meta.queryHashes)) {
              db.close();
              resolve('');
              return;
            }
            const getKey = (key: string) =>
              new Promise<unknown>((res, rej) => {
                const req = store.get(key);
                req.onsuccess = () => res(req.result);
                req.onerror = () => rej(req.error);
              });
            Promise.all([
              getKey('navigation'),
              ...meta.queryHashes.map((hash) => getKey(`q:${hash}`)),
            ])
              .then(([navRec, ...queryRecs]) => {
                db.close();
                const navigation =
                  navRec && typeof navRec === 'object' && (navRec as { build?: string }).build === meta.build
                    ? (navRec as { value?: unknown }).value ?? null
                    : null;
                const queries = queryRecs
                  .filter(
                    (rec): rec is { build: string; query: unknown } =>
                      Boolean(rec && typeof rec === 'object' && (rec as { build?: string }).build === meta.build && (rec as { query?: unknown }).query),
                  )
                  .map((rec) => rec.query);
                resolve(JSON.stringify({ build: meta.build, meta, navigation, queries }));
              })
              .catch((err) => {
                db.close();
                reject(err);
              });
          };
        };
      }),
  );
}

type ServerChange = { sent: string[]; cleared: number; release: () => void; dropStream: () => void };

/** What the screens keep in this window, read on a file of their origin that runs no script. */
async function keptByScreens(desktop: DesktopApp) {
  return desktop.app.evaluate(async ({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!;
    await webContents.loadURL('regularstaff://app/assets/tokens.css');
    const files = await webContents.session.getCacheSize();
    return webContents.executeJavaScript(`(async () => ({ files: ${files},
      session: Object.keys(sessionStorage), local: Object.keys(localStorage),
      databases: (await indexedDB.databases()).map(({ name }) => name), caches: await caches.keys(),
    }))()`) as Promise<{ files: number; session: string[]; local: string[]; databases: string[]; caches: string[] }>;
  });
}
const sessionText = (page: Page) => () => page.evaluate(() => new Promise<string>((resolve, reject) => {
  const request = indexedDB.open('panels-web-outbox');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const items = db.transaction('items').objectStore('items').getAll();
    items.onerror = () => reject(items.error);
    items.onsuccess = () => resolve(JSON.stringify({ ...sessionStorage, items: items.result }));
    db.close();
  };
}));

/** Ask the screens to keep their edits for a restart, as an update does. */
async function keepForRestart(page: Page): Promise<boolean | undefined> {
  return page.evaluate(() =>
    (window as unknown as { __regularStaffPrepareScreenReplacement?: (options: { restart: boolean }) => Promise<boolean> })
      .__regularStaffPrepareScreenReplacement?.({ restart: true }));
}

/** Record each message that the app forwards. The old server never answers one, so the next one waits. */
async function recordServerChange(desktop: DesktopApp, oldServer: string): Promise<void> {
  await desktop.app.evaluate(({ net }, old) => {
    const state: ServerChange = { sent: [], cleared: 0, release: () => {}, dropStream: () => {} };
    (globalThis as { serverChange?: ServerChange }).serverChange = state;
    const fetchFromServer = net.fetch.bind(net);
    net.fetch = (input: string | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/decision-operations/')) state.sent.push(url);
      if (init?.method === 'POST' && /\/conversation\/send$/.test(url)) {
        state.sent.push(url);
        if (url.startsWith(old)) return new Promise(() => {});
      }
      return fetchFromServer(input, init);
    };
  }, oldServer);
}
const openedFilesSize = (desktop: DesktopApp) => () =>
  desktop.app.evaluate(({ session }) => session.defaultSession.getCacheSize());

/** Open one file of a Ticket, so that the native side keeps a copy of it. */
async function openFile(desktop: DesktopApp, server: ServerHandle, ticketId: string): Promise<void> {
  const folder = join(server.root, 'files/tickets', ticketId, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'opened.html'), '<h1>Opened</h1>');
  expect(await desktop.window.evaluate((url) => fetch(url).then((answer) => answer.text()),
    `/files/tickets/${ticketId}/artifacts/opened.html`)).toBe('<h1>Opened</h1>');
  await expect.poll(openedFilesSize(desktop)).toBeGreaterThan(0);
}
const NOTHING_KEPT = { files: 0, session: [], local: [], databases: [], caches: [] };

/** Keep one decision in each place that holds one: waiting, refused, put back, and its files. Returns
 *  what each place then holds. */
async function keepDecision(page: Page, ticketId: string): Promise<string[]> {
  return page.evaluate(async (id) => {
    const identity = JSON.stringify([id, 7]);
    const saved = JSON.stringify({ version: 1, ticketId: id, operationId: 'old-decision',
      command: { decision: 'approve', field: 'brief', proposal_id: 7 },
      reason: { code: 'validation', message: 'The visible proposal changed.' } });
    const places = [`panels:outbox:decisions:old:${identity}`, `panels:outbox:decisions-returned:old:${identity}`];
    for (const place of places) localStorage.setItem(place, saved);
    const putBack = `panels:decision-put-back:${identity}`;
    sessionStorage.setItem(putBack, saved);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('panels-conversation-outgoing', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('messages');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const files = `panels.conversation.outgoing.review-draft:decision:${identity}`;
    await new Promise<void>((resolve, reject) => {
      const write = database.transaction('messages', 'readwrite');
      write.objectStore('messages').put([{ kind: 'text', text: 'File of the old decision' }], files);
      write.oncomplete = () => resolve();
      write.onabort = () => reject(write.error);
    });
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const read = database.transaction('messages').objectStore('messages').getAllKeys();
      read.onsuccess = () => resolve(read.result);
    });
    database.close();
    return [...places.filter((place) => localStorage.getItem(place)),
      ...[putBack].filter((place) => sessionStorage.getItem(place)), ...keys.map(String).filter((key) => key === files)];
  }, ticketId);
}

/** Leave a failure log for a server, under the name that the app gives it. */
function keepFailureLog(desktop: DesktopApp, address: string): string {
  const id = appFile(desktop, 'client-identity.json').device_id;
  const name = `failures-${createHash('sha256').update(JSON.stringify([address, id])).digest('hex')}.json`;
  writeFileSync(join(desktop.userData, name), JSON.stringify({ entries: [{ cause: 'crash', count: 1, at: 1 }] }));
  return name;
}
const failureLogs = (desktop: DesktopApp) => readdirSync(desktop.userData).filter((name) => name.startsWith('failures-'));

function appFile(desktop: DesktopApp, name: string): any {
  const path = join(desktop.userData, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

/** A page that comes back can have a still copy over it for a moment. */
const TICKET_TITLE = '.ticket-title:not([data-page-copy] *)';

test('the screens reach the server through the app, and links leave it', async ({ serverFactory, newContext }, testInfo) => {
  // Screen verification requires real files, while builds remain under TMPDIR.
  const appRoot = mkdtempSync(join(tmpdir(), 'desktop-forward-screens-'));
  for (const path of ['web/dist', 'assets', 'static'])
    cpSync(realpathSync(join(REPO_ROOT, path)), join(appRoot, path), { recursive: true });
  const server = await serverFactory({ appRoot });
  const ticketId = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({
        worker_type: 'coding',
        title: 'Desktop ticket before the change',
        brief: 'Agreed brief. [Outside page](https://example.com/new-window)',
        manager: { kind: 'chief', id: 'chief' },
      }),
      settleBrief: true,
    })
  ).id as string;

  const desktop = await launchDesktopApp({ localServerAddress: server.base });
  try {
    const page = desktop.window;
    await connectThisMac(page);
    await waitForScreens(page, WORKSPACE);

    expect(await pageUrl(page)).toMatch(/^regularstaff:\/\/app\//);
    const preferences = await desktop.app.evaluate(({ BrowserWindow }) => {
      const { sandbox, contextIsolation, nodeIntegration } = BrowserWindow.getAllWindows()[0]!.webContents.getLastWebPreferences()!;
      return { sandbox, contextIsolation, nodeIntegration };
    });
    expect(preferences).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false });

    // Observe the native HTTP hop, rather than the renderer's scheme request.
    await desktop.app.evaluate(({ session }, base) => {
      const observed: { path: string; method: string; identity: string | null; origin: string | null }[] = [];
      (globalThis as { forwardedRequests?: typeof observed }).forwardedRequests = observed;
      session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${base}/*`] }, (details: { url: string; method: string; resourceType: string; requestHeaders: Record<string, string> }, callback: (response: { requestHeaders: Record<string, string> }) => void) => {
        // The foreign iframe below navigates to HTTP directly, without the native forward.
        if (details.resourceType === 'subFrame') { callback({ requestHeaders: details.requestHeaders }); return; }
        const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), String(value)]));
        observed.push({ path: new URL(details.url).pathname, method: details.method, identity: headers['x-regular-staff-client'] ?? null, origin: headers.origin ?? null });
        callback({ requestHeaders: details.requestHeaders });
      });
    }, server.base);


    await desktop.app.evaluate(({ session }, base) => {
      const requests: { id: number; url: string; ended: boolean }[] = [];
      (globalThis as { nativeRequests?: typeof requests }).nativeRequests = requests;
      const filter = { urls: [`${base}/*`] };
      session.defaultSession.webRequest.onSendHeaders(filter, (details: { id: number; url: string }) => {
        requests.push({ id: details.id, url: details.url, ended: false });
      });
      const ended = (details: { id: number }) => {
        for (const request of requests) if (request.id === details.id) request.ended = true;
      };
      session.defaultSession.webRequest.onCompleted(filter, ended);
      session.defaultSession.webRequest.onErrorOccurred(filter, ended);
    }, server.base);
    const nativeRequests = () => desktop.app.evaluate(() =>
      (globalThis as { nativeRequests?: NativeRequest[] }).nativeRequests ?? []);

    await page.evaluate((id) => (location.hash = `#/workspace/${id}`), ticketId);
    const title = page.locator(TICKET_TITLE);
    await expect(title).toHaveText('Desktop ticket before the change', { timeout: WAIT_MS });
    await captureSuccess(page, 'desktop-ticket.png');

    // The hidden sidebar preview stays open, and a backdrop is as large as the window. If either one is
    // `no-drag`, a Mac window cannot be moved by its top strip. Only a menu on screen can be.
    await test.step('only a menu on screen stops the window drag', async () => {
      const popovers = () => page.evaluate(() => [...document.querySelectorAll('.popover-panel:popover-open')].map((panel) => [
        panel.getAttribute('role') ?? 'preview',
        ...[undefined, '::backdrop'].map((part) => getComputedStyle(panel, part).getPropertyValue('-webkit-app-region')),
      ]));
      await expect.poll(popovers).toEqual([['preview', 'none', 'none']]);
      const actions = page.locator('[data-page-actions]').first();
      await actions.click();
      await expect.poll(popovers).toEqual(expect.arrayContaining([['menu', 'no-drag', 'none'], ['preview', 'none', 'none']]));
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-page-actions-menu]')).toHaveCount(0);
    });

    await api.patch(server, `/api/tickets/${ticketId}`, { title: 'Desktop ticket after the change' });
    await expect(title).toHaveText('Desktop ticket after the change', { timeout: WAIT_MS });

    await test.step('native resume opens a fresh live socket through the sandboxed preload', async () => {
      const liveOpens = () => page.evaluate(() =>
        (window as unknown as { __plannerDebug: { sseOpens: number } }).__plannerDebug.sseOpens);
      const before = await liveOpens();
      const liveUrl = new URL('/api/live', server.base);
      liveUrl.protocol = 'ws:';
      const started = performance.now();
      await Promise.all([
        page.waitForEvent('websocket', { predicate: socket => socket.url() === liveUrl.href, timeout: WAIT_MS }),
        desktop.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); }),
      ]);
      await expect.poll(liveOpens, { timeout: WAIT_MS }).toBe(before + 1);
      console.log(`DESKTOP_WAKE_RECONNECT_MS ${Math.round(performance.now() - started)}`);
    });

    const write = await page.evaluate(async (ticket) => {
      const response = await fetch('/api/tickets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ticket),
      });
      return { status: response.status, body: await response.text() };
    }, newTicket('Ticket written by the desktop app'));
    expect(write.status, write.body).toBe(200);
    expect(JSON.stringify(await api.get(server, '/api/tickets?detail=summary'))).toContain('Ticket written by the desktop app');

    await test.step('the native metadata helper reads the bridge floor', async () => {
      const compatibility = await desktop.app.evaluate(async ({ app }, address) => {
        const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/build/main.js`);
        const { fetchDesktopCompatibility } = load('./server_meta.js') as {
          fetchDesktopCompatibility(address: string): Promise<{ minimum_bridge_version: number }>;
        };
        return fetchDesktopCompatibility(address);
      }, server.base);
      expect(compatibility).toEqual({ minimum_bridge_version: 11 });
    }, { timeout: WAIT_MS * 3 });

    await test.step('the native forward identifies API reads and files', async () => {
      // The native identity replaces a renderer-supplied value on reads and files too.
      await page.evaluate(async () => {
        await (await fetch('/api/meta', { headers: { 'X-Regular-Staff-Client': 'renderer override' } })).text();
        await (await fetch('/files/missing-client-identity-proof')).text();
      });
    }, { timeout: WAIT_MS * 3 });

    await test.step('a foreign frame cannot write through the forward', async () => {
      // A page from another site inside the app, such as one an artifact frame opened,
      // cannot write through the forward.
      await page.evaluate(
        (src) =>
          new Promise<void>((done) => {
            const frame = Object.assign(document.createElement('iframe'), { src, name: 'foreign' });
            frame.onload = () => done();
            document.body.append(frame);
          }),
        `${server.base}/api/meta`,
      );
      await page.frame({ name: 'foreign' })!.evaluate(
        (ticket) =>
          fetch('regularstaff://app/api/tickets', {
            method: 'POST',
            mode: 'no-cors',
            body: new Blob([JSON.stringify(ticket)]),
          }).catch(() => undefined),
        newTicket('Ticket written by a foreign page'),
      );
      expect(JSON.stringify(await api.get(server, '/api/tickets?detail=summary'))).not.toContain('Ticket written by a foreign page');
    }, { timeout: WAIT_MS * 3 });

    const brief = page.locator('[data-stage-state][data-field="brief"]');
    await brief.locator('.step').click();
    await brief.locator('[data-markdown-inline-edit] a').click();
    await page.evaluate(() => {
      const link = Object.assign(document.createElement('a'), { href: 'https://example.org/plain-link' });
      document.body.append(link);
      link.click();
    });
    await expect.poll(desktop.openedOutside, { timeout: WAIT_MS }).toEqual([
      'https://example.com/new-window',
      'https://example.org/plain-link',
    ]);
    expect(await pageUrl(page)).toMatch(/^regularstaff:\/\/app\//);

    // A same-origin artifact reaches the parent's exposed bridge. The IPC sender is
    // the top app frame, so only the separate setup origin prevents a server change.
    const artifactDirectory = join(server.root, 'files', 'tickets', ticketId, 'artifacts');
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(join(artifactDirectory, 'bridge.html'), '<h1>Artifact</h1>');
    await page.evaluate((src) => new Promise<void>((resolve) => {
      const frame = document.createElement('iframe');
      frame.name = 'artifact';
      frame.src = src;
      frame.onload = () => resolve();
      document.body.append(frame);
    }), `/files/tickets/${ticketId}/artifacts/bridge.html`);
    const bridgeAnswer = await page.frame({ name: 'artifact' })!.evaluate((address) =>
      (parent as unknown as { regularStaff: { useServerAddress(address: string): Promise<unknown> } }).regularStaff
        .useServerAddress(address).then(() => 'answered', (error: Error) => error.message), server.base);
    expect(bridgeAnswer).toContain('Only the address page can change the server address.');
    // A server setup takes a password, and a join installs machine code on this Mac. So only the
    // setup page can start or read them.
    const reachSetup = () => Promise.all((['setUpServer', 'serverSetup', 'cancelServerSetup', 'openServerSetupPage', 'serverSetupCommand', 'findNewServer', 'thisMacQuestion', 'leaveThisMac', 'joinThisMac'])
      .map((method) => (parent as unknown as { regularStaff: Record<string, (value: unknown) => Promise<unknown>> }).regularStaff[method]!({ address: '127.0.0.1', password: '' })
        .then(() => 'answered', (error: Error) => error.message)));
    for (const answers of [await page.frame({ name: 'artifact' })!.evaluate(reachSetup), await page.evaluate(reachSetup)])
      for (const answer of answers) expect(answer).toContain('Only setup can');
    // The explicit authorization error proves refusal before validation, storage and navigation.
    expect(await page.evaluate(() => (window as unknown as { regularStaff: { storedServerAddress(): Promise<string> } }).regularStaff.storedServerAddress())).toBe(server.base);
    expect(await pageUrl(page)).toMatch(/^regularstaff:\/\/app\//);

    await test.step('only the app itself, and no artifact, sets the address of the home', async () => {
      const settings = { login: 'mira@example.com', origin: 'https://mira-air.tail3f9c2.ts.net' };
      const config = server.environment.REGULAR_STAFF_CONFIG_PATH!;
      const before = readFileSync(config, 'utf8');
      const post = async ({ url, body }: { url: string; body: unknown }) => {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return (await response.json() as { error?: { message: string } }).error?.message;
      };
      const artifact = page.frame({ name: 'artifact' })!;
      // Each spelling is the same path to the server. The request after them skips the app's forward.
      for (const path of ['/api/machines/home-address', '/api/machines/%68ome-address', '/api/machines\\home-address'])
        expect(await artifact.evaluate(post, { url: path, body: settings })).toBe(process.platform === 'linux' ? 'Only the desktop app itself can set the home address' : 'Only the Mac app itself can set the home address');
      await artifact.evaluate(([url, body]) => fetch(url!, { method: 'POST', mode: 'no-cors', body }).then(() => undefined, () => undefined),
        [`${server.base}/api/machines/home-address`, JSON.stringify(settings)]);
      const browser = await (await newContext()).newPage();
      await browser.goto(`${server.base}/files/tickets/${ticketId}/artifacts/bridge.html`);
      await expect(browser.getByRole('heading', { name: 'Artifact' })).toBeVisible({ timeout: WAIT_MS });
      expect(await browser.evaluate(post, { url: '/api/machines/home-address', body: settings })).toBe('A page cannot set the address of this home');
      await browser.close();
      expect(readFileSync(config, 'utf8')).toBe(before);

      // The app's own call works on a new home, and on one that took the same address before.
      const shared = await serverFactory({ appRoot, environment: {
        REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
        REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: settings.login,
        REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: settings.origin,
      } });
      for (const home of [server.base, shared.base]) {
        const answer = await desktop.app.evaluate(async ({ app }, [address, plan]) => {
          const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/build/main.js`);
          return load('./home_sharing_mac.js').macSharingSteps(address, 'iphone', async () => {}).setHome(plan);
        }, [home, settings] as const);
        expect(answer).toEqual({ kind: 'taken' });
      }
      expect(readFileSync(config, 'utf8')).toContain(settings.origin);
      // The home received the artifact's direct write and the app's own call, and nothing from the forward.
      const sent = await desktop.app.evaluate(() => (globalThis as { forwardedRequests?: ForwardedRequest[] }).forwardedRequests ?? []);
      expect(sent.filter(({ path, method }) => method === 'POST' && decodeURIComponent(path) === '/api/machines/home-address').map(({ origin }) => origin))
        .toEqual(['regularstaff://app', null]);
    });

    await test.step('closed page streams release native upstream requests', async () => {
      const started = performance.now();
      for (let index = 0; index < 8; index++) {
        const marker = `desktop-close-${index}`;
        await page.evaluate(marker => new Promise<void>((resolve, reject) => {
          const source = new EventSource(`/api/notifications/desktop?proof=${marker}`);
          (window as unknown as { proofStream: EventSource }).proofStream = source;
          source.onopen = () => resolve();
          source.onerror = () => reject(new Error('The forwarded notification stream did not open.'));
        }), marker);
        await expect.poll(async () => (await nativeRequests()).some(request => request.url.includes(marker) && !request.ended), { timeout: WAIT_MS }).toBe(true);
        await page.evaluate(() => (window as unknown as { proofStream: EventSource }).proofStream.close());
        await expect.poll(async () => {
          const requests = (await nativeRequests()).filter(request => request.url.includes(marker));
          return requests.length > 0 && requests.every(request => request.ended);
        }, { timeout: WAIT_MS }).toBe(true);
      }
      console.log(`DESKTOP_STREAM_CLOSURE_MS ${Math.round(performance.now() - started)}`);
    });

    await test.step('eight Ticket selections and rapid replacements retain usable streams', async () => {
      const started = performance.now();
      const tickets: { id: string; title: string; brief: string }[] = [];
      for (let index = 1; index <= 8; index++) {
        const ticket = { ...newTicket(`Desktop navigation ${index}`), brief: `Desktop navigation body ${index}.` };
        const created = await api.post(server, '/api/tickets', ticket);
        tickets.push({ id: String(created.id), ...ticket });
      }
      const checkTicket = async (target: Page, ticket: typeof tickets[number]) => {
        await target.evaluate(id => { location.hash = `#/workspace/${id}`; }, ticket.id);
        await expect(target.locator(TICKET_TITLE)).toHaveText(ticket.title, { timeout: WAIT_MS });
        await expect(target.getByText(ticket.brief, { exact: true })).toBeVisible({ timeout: WAIT_MS });
      };
      for (const ticket of tickets) await checkTicket(page, ticket);
      await captureSuccess(page, 'desktop-eight-tickets.png');

      // The navigation feed is a subscription on the page's own WebSocket, not a forwarded request.
      // Replace each scope at once, so that every earlier subscription is ended before its snapshot.
      for (const ticket of tickets) await page.evaluate(id => { location.hash = `#/workspace/${id}`; }, ticket.id);
      const current = tickets.at(-1)!;
      await expect(page.locator(TICKET_TITLE)).toHaveText(current.title, { timeout: WAIT_MS });
      const read = await page.evaluate(async () => (await fetch('/api/meta')).status);
      expect(read).toBe(200);
      await api.patch(server, `/api/tickets/${current.id}`, { title: 'Desktop navigation live update' });
      await expect(page.locator(TICKET_TITLE)).toHaveText('Desktop navigation live update', { timeout: WAIT_MS });
      current.title = 'Desktop navigation live update';

      // The diagnostic control shares this exact private server and its eight Tickets.
      const context = await newContext();
      const browserPage = await context.newPage();
      await browserPage.goto(server.base);
      await waitForScreens(browserPage, WORKSPACE);
      for (const ticket of tickets) await checkTicket(browserPage, ticket);
      await captureSuccess(browserPage, 'browser-eight-tickets.png');
      await browserPage.close();
      const trace = JSON.stringify(await nativeRequests(), null, 2);
      await testInfo.attach('native-stream-requests', { body: trace, contentType: 'application/json' });
      if (process.env.REGULAR_STAFF_UI_PROOF_DIR)
        writeFileSync(join(process.env.REGULAR_STAFF_UI_PROOF_DIR, 'native-stream-requests.json'), trace);
      console.log(`DESKTOP_NAVIGATION_AND_CONTROL_MS ${Math.round(performance.now() - started)}`);
    });

    await test.step('native video controls seek through the app protocol', async () => {
      const started = performance.now();
      createVideoFixture(join(server.root, 'files/tickets', ticketId, 'artifacts'));
      await page.evaluate(id => {
        location.hash = `#/workspace/${id}?source=ticket&ticket=${id}&path=artifacts%2Fscreen-recording.mp4`;
      }, ticketId);
      const player = page.locator('[data-ticket-artifact]:not([data-artifact-waiting]) video');
      await expect(player).toBeVisible({ timeout: WAIT_MS });
      // Give the shared 160px fixture enough room for the native timeline and controls.
      await player.evaluate((video: HTMLVideoElement) => { video.style.width = '640px'; });
      let box = (await player.boundingBox())!;
      await page.mouse.click(box.x + 24, box.y + box.height - 48);
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(1);
      await player.evaluate((video: HTMLVideoElement) => video.pause());
      box = (await player.boundingBox())!;
      const x = (fraction: number) => box.x + 16 + (box.width - 32) * fraction;
      const y = box.y + box.height - 22;
      const near = async (target: number) => {
        await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.seeking), { timeout: WAIT_MS }).toBe(false);
        await expect.poll(() => player.evaluate((video: HTMLVideoElement, target) => Math.abs(video.currentTime - target), target), { timeout: WAIT_MS }).toBeLessThan(0.3);
      };
      await page.mouse.click(x(0.75), y);
      await near(3);
      await page.mouse.click(x(0.25), y);
      await near(1);
      await page.mouse.move(x(0.25), y);
      await page.mouse.down();
      await page.mouse.move(x(0.6), y, { steps: 10 });
      await page.mouse.up();
      await near(2.4);
      await captureSuccess(page, 'desktop-video-scrub.png');
      await page.locator('[data-ticket-artifact-close]').click();
      console.log(`DESKTOP_VIDEO_SCRUB_MS ${Math.round(performance.now() - started)}`);
    });

    await test.step('compressed responses keep decoded bytes and remove obsolete headers', async () => {
      const path = '/api/tickets?detail=full';
      const compressed = await fetch(`${server.base}${path}`, { headers: { 'accept-encoding': 'gzip' } });
      expect(compressed.headers.get('content-encoding')).toBe('gzip');
      const expected = await compressed.text();
      const decoded = await page.evaluate(async path => {
        const response = await fetch(path, { headers: { 'accept-encoding': 'gzip' } });
        return { text: await response.text(), encoding: response.headers.get('content-encoding'), length: response.headers.get('content-length') };
      }, path);
      expect(decoded).toEqual({ text: expected, encoding: null, length: null });
    });

    await test.step('forwarded requests share identity and the server retains it', async () => {
      const forwarded = await desktop.app.evaluate(() => (globalThis as { forwardedRequests?: ForwardedRequest[] }).forwardedRequests ?? [])
        // The artifact step above sent its write to the server directly.
        .then((requests) => requests.filter(({ path }) => path !== '/api/machines/home-address'));
      for (const path of ['/api/meta', '/api/tickets', '/files/missing-client-identity-proof', '/api/notifications/desktop'])
        expect(forwarded.some((request) => request.path === path)).toBe(true);
      const identities = forwarded.map((request) => {
        expect(request.origin).toBeNull();
        expect(request.identity).not.toBeNull();
        return JSON.parse(request.identity!);
      });
      const nativeIdentity = identities[0];
      expect(nativeIdentity).toMatchObject({ kind: 'desktop', version: expect.any(String), bridge_version: 13, address_scheme: 'regularstaff', device_id: expect.any(String) });
      for (const identity of identities) expect(identity).toEqual(nativeIdentity);
      expect(await page.evaluate(() => (window as unknown as { regularStaff: { liveConnection(): Promise<unknown> } }).regularStaff.liveConnection()))
        .toEqual({ address: server.base, identity: nativeIdentity });
      expect(withDatabase(server, (db) => db.read((sql) => sql.get<{ identity_json: string }>(
        "SELECT identity_json FROM client_versions WHERE kind='desktop' AND device_id=?", [nativeIdentity.device_id],
      )))?.identity_json).toBe(JSON.stringify(nativeIdentity));
    }, { timeout: WAIT_MS * 3 });

    await test.step('a stopped server produces a network failure', async () => {
      await stopServer(server);
      const failure = await page.evaluate(() =>
        fetch('/api/meta').then((response) => `HTTP ${response.status}`, (error: Error) => error.name),
      );
      expect(failure).toBe('TypeError');
    }, { timeout: WAIT_MS * 3 });
  } finally {
    await test.step('close the desktop app', () => desktop.app.close(), { timeout: WAIT_MS * 3 });
    rmSync(appRoot, { recursive: true, force: true });
  }
});

test('a link in a message opens in the browser, and a page of the connected server opens in the app', async ({ railServer }) => {
  const server = railServer;
  const conversationId = 'desktop-link-conversation';
  const ticketId = await createTicketConversation(server, { conversationId, title: 'Ticket with links' });
  const otherId = String((await api.post(server, '/api/tickets', newTicket('Ticket the link opens'))).id);
  await post(server, `/api/test/signals/${conversationId}/message`, {
    kind: 'ticket',
    id: ticketId,
    label: 'Proof Worker',
    text: `A test copy runs at https://panels.example.org:8473, and [the ticket](${server.base}/#/workspace/${otherId}) is here.`,
  });
  const desktop = await launchDesktopApp({ localServerAddress: server.base });
  try {
    const page = desktop.window;
    // Risk: a home answers requests on the live connection only with an address that it knows, and
    // homes from before the new address know only the earlier one. The slower way hides the loss.
    await desktop.app.evaluate(({ session }) => {
      session.defaultSession.webRequest.onSendHeaders({ urls: ['ws://*/*'] }, ({ requestHeaders }: { requestHeaders: Record<string, string> }) => {
        (globalThis as { liveOrigin?: string }).liveOrigin = requestHeaders.Origin ?? 'none';
      });
    });
    const answersRequests = new Promise<boolean>(done => page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(String(payload)) as { kind?: string; data?: { requests?: boolean } };
      if (frame.kind === 'ready') done(frame.data?.requests === true);
    })));
    await connectThisMac(page);
    await waitForScreens(page, WORKSPACE);
    expect(await answersRequests).toBe(true);
    expect(await desktop.app.evaluate(() => (globalThis as { liveOrigin?: string }).liveOrigin)).toBe('regularstaff://app');
    await page.evaluate((id) => (location.hash = `#/workspace/${id}`), ticketId);
    await page.locator('[data-conversation-expand]').dispatchEvent('click');
    const links = page.locator('.markdown-block a');
    await expect(links).toHaveCount(2, { timeout: WAIT_MS });
    await desktop.app.evaluate(({ dialog }) => {
      const shown: string[] = [];
      (globalThis as { shownDialogs?: string[] }).shownDialogs = shown;
      dialog.showMessageBox = (async (_window: unknown, options: { detail?: string }) => {
        shown.push(options.detail ?? '');
        return { response: 0, checkboxChecked: false };
      }) as unknown as typeof dialog.showMessageBox;
    });
    // A press as the person makes it: the mouse at the link, not a call on the element.
    // Playwright's own click waits for a navigation that the shell cancels, so it is not used.
    const press = async (index: number) => {
      const place = () => page.evaluate((i) => {
        const link = document.querySelectorAll('.markdown-block a')[i]!;
        link.scrollIntoView({ block: 'center' });
        const { x, y, height } = link.getBoundingClientRect();
        return { x, y, height, hit: document.elementFromPoint(x + 3, y + height / 2) === link };
      }, index);
      // The conversation is still moving into place when its first link appears.
      let box = await place();
      for (let settled = 0; settled < 3; ) {
        await page.waitForTimeout(100);
        const next = await place();
        settled = next.x === box.x && next.y === box.y && next.hit ? settled + 1 : 0;
        box = next;
      }
      await page.mouse.click(box.x + 3, box.y + box.height / 2);
    };

    await press(0);
    await expect.poll(desktop.openedOutside, { timeout: WAIT_MS }).toEqual(['https://panels.example.org:8473/']);

    await press(1);
    await expect.poll(() => pageUrl(page), { timeout: WAIT_MS }).toBe(`regularstaff://app/#/workspace/${otherId}`);
    await expect(page.locator(TICKET_TITLE)).toHaveText('Ticket the link opens', { timeout: WAIT_MS });
    expect(await desktop.openedOutside()).toEqual(['https://panels.example.org:8473/']);

    await page.evaluate(() => window.open('ftp://files.example.org/report', '_blank'));
    await expect
      .poll(() => desktop.app.evaluate(() => (globalThis as { shownDialogs?: string[] }).shownDialogs ?? []), { timeout: WAIT_MS })
      .toEqual([expect.stringContaining('ftp://files.example.org/report')]);
    expect(await desktop.openedOutside()).toEqual(['https://panels.example.org:8473/']);
  } finally {
    await desktop.app.close();
  }
});

test('setup works offline, and the app keeps an address and window place', async ({
  server,
}) => {
  const nothing = await closedAddress();
  const first = await launchDesktopApp({ localServerAddress: nothing });
  const place = { x: 120, y: 80, width: 1000, height: 700 };
  try {
    const page = first.window;
    await leaveHello(page);
    await expect(page.getByRole('heading', { name: 'Where should Regular Staff live?' })).toBeVisible({ timeout: WAIT_MS });
    await openAddressForm(page);
    expect(await pageUrl(page)).toBe('regularstaff://setup/');

    await page.fill('#address', nothing);
    await page.click('#connect');
    await expect(page.locator('#problem')).toContainText('No Regular Staff server answered', { timeout: WAIT_MS });
    await captureSuccess(page, 'desktop-address-page.png');

    await page.fill('#address', server.base);
    await page.click('#connect');
    await waitForScreens(page, WORKSPACE);
    await captureSuccess(page, 'desktop-workspace.png');

    await first.app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0]!.setBounds(bounds), place);
    // Risk: an app from before the new address keeps unsent text and files under the earlier one.
    await first.app.evaluate(async ({ BrowserWindow, session }) => {
      const earlier = new BrowserWindow({ show: false });
      await earlier.loadURL('panels://app/saved-data-move');
      await earlier.webContents.executeJavaScript(`(async () => {
        localStorage.setItem('unsent', 'Keep the café open ☕');
        const opening = indexedDB.open('unsent-files', 3);
        opening.onupgradeneeded = () => {
          opening.result.createObjectStore('by-name').put({ file: new File(['a'.repeat(3e6)], 'film.mp4', { type: 'video/mp4' }), at: new Date(5) }, 'one');
          opening.result.createObjectStore('by-id', { keyPath: 'id', autoIncrement: true }).createIndex('kind', 'kind');
        };
        await new Promise((done, fail) => { opening.onsuccess = done; opening.onerror = fail; });
        const change = opening.result.transaction('by-id', 'readwrite', { durability: 'strict' });
        change.objectStore('by-id').put({ kind: 'draft' });
        await new Promise(done => { change.oncomplete = done; });
        opening.result.close();
      })()`);
      session.defaultSession.flushStorageData();
      await new Promise(done => setTimeout(done, 1_000));
      earlier.destroy();
    });
  } finally {
    await first.app.close();
  }
  rmSync(join(first.userData, 'saved-data-move.json'));

  const second = await launchDesktopApp({ localServerAddress: nothing, userData: first.userData });
  try {
    await waitForScreens(second.window, WORKSPACE);
    const bounds = await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
    expect(bounds).toEqual(place);
    const saved = await second.app.evaluate(async ({ BrowserWindow }) => {
      const page = new BrowserWindow({ show: false });
      const read = async (address: string) => {
        await page.loadURL(address);
        return page.webContents.executeJavaScript(`(async () => {
          const names = (await indexedDB.databases()).map(({ name }) => name);
          if (!names.includes('unsent-files')) return { text: localStorage.getItem('unsent'), names };
          const opening = indexedDB.open('unsent-files');
          await new Promise(done => { opening.onsuccess = done; });
          const get = (store, key) => new Promise(done => {
            const request = opening.result.transaction(store).objectStore(store).get(key);
            request.onsuccess = () => done(request.result);
          });
          const { file, at } = await get('by-name', 'one');
          const draft = await get('by-id', 1);
          const indexes = [...opening.result.transaction('by-id').objectStore('by-id').indexNames];
          const version = opening.result.version;
          opening.result.close();
          return { text: localStorage.getItem('unsent'), version, file: [file.name, file.type, (await file.text()).length], at: at.getTime(), draft, indexes };
        })()`);
      };
      const result = [await read('regularstaff://app/assets/tokens.css'), await read('panels://app/saved-data-move')];
      page.destroy();
      return result;
    });
    expect(saved).toEqual([
      { text: 'Keep the café open ☕', version: 3, file: ['film.mp4', 'video/mp4', 3e6], at: 5, draft: { kind: 'draft', id: 1 }, indexes: ['kind'] },
      { text: null, names: [] },
    ]);
  } finally {
    await second.app.close();
  }

  // Without its state file, the app must not replace the moved data with the empty earlier storage.
  rmSync(join(first.userData, 'saved-data-move.json'));
  const third = await launchDesktopApp({ localServerAddress: nothing, userData: first.userData });
  try {
    await waitForScreens(third.window, WORKSPACE);
    expect(await third.window.evaluate(() => localStorage.getItem('unsent'))).toBe('Keep the café open ☕');
  } finally {
    await third.app.close();
  }
});

type RecordedNotification = { title: string; body: string; emit(event: 'click'): boolean };

// Only the built app against a live server can prove the native path: Electron's network
// stack holds the server's notification stream, the native side shows what the policy
// allowed, and a click opens the right screen. macOS itself is replaced by a recorder.
test('the native side shows a notification from the server, and a click opens its place', async ({ railServer }) => {
  const server = railServer;
  const ticketId = String((await api.post(server, '/api/tickets', newTicket('Ticket that waits on Khushal'))).id);
  await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  const desktop = await launchDesktopApp({ localServerAddress: server.base });
  try {
    const page = desktop.window;
    await desktop.app.evaluate(({ Notification }) => {
      const shown: RecordedNotification[] = [];
      (globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications = shown;
      Notification.prototype.show = function (this: RecordedNotification) {
        shown.push(this);
      };
    });
    await connectThisMac(page);
    await waitForScreens(page, WORKSPACE);

    // In the app, Settings says that the Mac gets the notifications, not that Web Push is missing.
    // The native side opened its stream at start, long before this screen is up.
    await page.evaluate(() => (location.hash = '#/settings/notifications'));
    const device = page.locator('[data-settings-row="notifications:device"]');
    await expect(device).toContainText(process.platform === 'linux' ? 'This computer gets alerts only while the app is open' : 'This Mac gets the notifications', { timeout: WAIT_MS });
    await captureSuccess(page, 'desktop-notification-settings.png');

    await proposeAsWorker(server, ticketId, 'A proposal for Khushal.');
    await api.post(server, '/api/test/poll/notifications', {});
    const shown = () =>
      desktop.app.evaluate(() =>
        ((globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications ?? []).map(
          ({ title, body }) => ({ title, body }),
        ),
      );
    await expect.poll(shown, { timeout: WAIT_MS }).toEqual([
      { title: 'Ticket that waits on Khushal', body: expect.stringContaining('is ready for your review') },
    ]);

    await desktop.app.evaluate(() =>
      (globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications![0]!.emit('click'),
    );
    await expect.poll(() => pageUrl(page), { timeout: WAIT_MS }).toBe(`regularstaff://app/#/workspace/${ticketId}`);
    await expect(page.locator(TICKET_TITLE)).toHaveText('Ticket that waits on Khushal', { timeout: WAIT_MS });
  } finally {
    await desktop.app.close();
  }
});

test('the app reopens with the last session, marks it until the server replaces it, and drops it for another server', async ({
  server,
  serverFactory,
}) => {
  const ticketId = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify(newTicket('Saved ticket before the change')),
      settleBrief: true,
    })
  ).id as string;
  const nothing = await closedAddress();
  const title = (page: Page) => page.locator(TICKET_TITLE);
  const railRow = (page: Page) => page.locator(`[data-ticket-id="${ticketId}"]`).first();
  const savedMark = (page: Page) => page.locator('[data-navigation-health]:visible');

  const first = await launchDesktopApp({ localServerAddress: server.base });
  try {
    await connectThisMac(first.window);
    await waitForScreens(first.window, WORKSPACE);
    await first.window.evaluate((id) => (location.hash = `#/workspace/${id}`), ticketId);
    await expect(title(first.window)).toHaveText('Saved ticket before the change', { timeout: WAIT_MS });
    await expect.poll(() => savedSession(first.window), { timeout: WAIT_MS }).toContain('Saved ticket before the change');
    // Risk: session storage ends with the process, so an update restart loses an unsaved draft.
    await first.window.locator('[data-conversation-input]').first().fill('draft kept across the restart');
    // Risk: a skip that waits in the outbox is lost in the restart, and its card comes back. One
    // waits for this server, and one for another server that must not get it here.
    const { scope: home } = await api.get(server, '/api/review/queue');
    await first.window.evaluate(([servers, id]) => {
      const target = JSON.stringify(['ticket', id]);
      const entry = { kind: 'ticket', id, marks: { proposal: null, messages: {}, asks: {} }, at: Date.now(), whole: true };
      for (const name of servers) localStorage.setItem(`panels:outbox:review-skips:${name}:${target}`, JSON.stringify({ version: 1, entries: { [target]: entry } }));
    }, [[String(home), 'another-home'], ticketId] as const);
    expect(await keepForRestart(first.window)).toBe(true);
  } finally {
    await first.app.close();
  }

  await api.patch(server, `/api/tickets/${ticketId}`, { title: 'Saved ticket after the change' });
  const second = await launchDesktopApp({ localServerAddress: nothing, userData: first.userData });
  try {
    const page = second.window;
    await expect(title(page)).toHaveText('Saved ticket after the change', { timeout: WAIT_MS });
    await expect(page.locator('[data-conversation-input]').first()).toHaveValue('draft kept across the restart');
    // Both came back. The one for this server went, though nobody opened Review.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).flatMap((name) => name.split('panels:outbox:review-skips:')[1]?.split(':')[0] ?? [])),
      { timeout: WAIT_MS }).toEqual(['another-home']);
    expect(await pageUrl(page)).toBe(`regularstaff://app/#/workspace/${ticketId}`);
    await expect(savedMark(page)).toHaveCount(0, { timeout: WAIT_MS });
    await expect.poll(() => savedSession(page), { timeout: WAIT_MS }).toContain('Saved ticket after the change');

    await openFile(second, server, ticketId);
    // Work for this server's Chief: a message with no answer, one that waits behind it, and a draft.
    await recordServerChange(second, server.base);
    await page.evaluate(() => (location.hash = '#/workspace/chief-of-staff'));
    const words = page.locator('[data-conversation-input]');
    for (const message of ['Unanswered by the old Chief', 'Waiting for the old Chief']) {
      await expect(words).toBeEnabled({ timeout: WAIT_MS });
      await words.fill(message);
      await words.press('Enter');
      await expect(words).toHaveValue('', { timeout: WAIT_MS });
    }
    await words.fill('Draft for the old Chief');
    await expect.poll(sessionText(page), { timeout: WAIT_MS }).toContain('Draft for the old Chief');
    await page.evaluate((id) => (location.hash = `#/workspace/${id}`), ticketId);
    await expect(title(page)).toHaveText('Saved ticket after the change', { timeout: WAIT_MS });
    expect(await keepForRestart(page)).toBe(true);
  } finally {
    await second.app.close();
  }

  const other = await serverFactory({ appRoot: desktopScreensRoot });
  const otherTicket = (await api.post(other, '/api/tickets', newTicket('Ticket of the other server'))).id as string;
  await stopServer(server);
  const third = await launchDesktopApp({ localServerAddress: nothing, userData: first.userData });
  try {
    const page = third.window;
    await recordServerChange(third, server.base);
    await third.app.evaluate(({ Notification, powerMonitor }, oldServer) => {
      powerMonitor.emit('lock-screen');
      // One notification of the old server, on the stream that the app opens again.
      const shown: RecordedNotification[] = [];
      (globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications = shown;
      Notification.prototype.show = function (this: RecordedNotification) { shown.push(this); };
      const nativeFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url === `${oldServer}/api/notifications/desktop`)
          return new Response(`data: ${JSON.stringify({ title: 'Old', body: 'Old', route: '/#/workspace/chief-of-staff', tag: 'old' })}\n\n`);
        if (!url.endsWith('/api/notifications/desktop')) return nativeFetch(input, init);
        const drop = new AbortController();
        (globalThis as unknown as { serverChange: ServerChange }).serverChange.dropStream = () => drop.abort();
        return nativeFetch(input, { ...init, signal: AbortSignal.any([init!.signal!, drop.signal]) });
      };
    }, server.base);
    await expect(title(page)).toHaveText('Saved ticket after the change', { timeout: WAIT_MS });
    await expect(railRow(page)).toBeVisible();
    await expect(page.locator('[data-shell-status]:visible')).toContainText("Can't reach Regular Staff", { timeout: WAIT_MS });
    await expect(page.locator('[data-shell-status]:visible [data-out]')).toHaveCount(0);
    await captureSuccess(page, 'desktop-last-session-offline.png');

    await third.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.loadURL('regularstaff://setup/'));
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(title(page)).toHaveText('Saved ticket after the change', { timeout: WAIT_MS });

    // The old Chief's opened file, draft and waiting message came along, so they are there to be dropped.
    expect(await openedFilesSize(third)()).toBeGreaterThan(0);
    await expect.poll(sessionText(page), { timeout: WAIT_MS }).toContain('Waiting for the old Chief');
    expect(await sessionText(page)()).toContain('Draft for the old Chief');
    expect(await keepDecision(page, ticketId)).toHaveLength(4);
    const oldFailures = keepFailureLog(third, server.base);

    await page.getByRole('button', { name: "Can't reach Regular Staff" }).click();
    await expect(page.getByRole('dialog')).toContainText(server.base);
    await captureSuccess(page, 'desktop-cannot-reach-server.png');
    await page.getByRole('link', { name: 'Change server…', exact: true }).click();
    await expect.poll(() => pageUrl(page)).toBe('regularstaff://setup/');
    await openAddressForm(page);
    await page.fill('#address', other.base);
    const identity = appFile(third, 'client-identity.json').device_id;
    expect(appFile(third, 'connection-events.json')).toHaveLength(1);

    // The first clean-up fails. The second holds after it cleared, before the address
    // is stored. The third is Remove, and holds too.
    await third.app.evaluate(({ session }) => {
      const state = (globalThis as unknown as { serverChange: ServerChange }).serverChange;
      const clear = session.defaultSession.clearStorageData.bind(session.defaultSession);
      let calls = 0;
      session.defaultSession.clearStorageData = async (options?: object) => {
        calls += 1;
        if (calls === 1) throw new Error('The disk is full');
        await clear(options);
        state.cleared += 1;
        if (calls === 2 || calls === 3) await new Promise<void>((release) => { state.release = release; });
      };
    });
    const cleared = () => third.app.evaluate(() =>
      (globalThis as unknown as { serverChange: ServerChange }).serverChange.cleared);
    const sent = () => third.app.evaluate(() =>
      (globalThis as unknown as { serverChange: ServerChange }).serverChange.sent);
    await page.click('#connect');
    await expect(page.locator('#address-form')).toContainText('could not clear the data', { timeout: WAIT_MS });
    expect(appFile(third, 'server.json').address).toBe(server.base);
    expect(appFile(third, 'connection-events.json')).toHaveLength(1);
    expect(failureLogs(third)).toContain(oldFailures);

    const sentBefore = await sent();
    await page.click('#connect');
    await expect.poll(cleared, { timeout: WAIT_MS }).toBe(1);
    // A click on the old server's notification cannot open the screens during the change.
    await third.app.evaluate(() =>
      (globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications![0]!.emit('click'));
    await page.waitForTimeout(1_000);
    expect(await pageUrl(page)).toBe('regularstaff://setup/');
    expect(await keptByScreens(third)).toEqual(NOTHING_KEPT);
    expect(appFile(third, 'server.json').address).toBe(server.base);
    await third.app.evaluate(() => (globalThis as unknown as { serverChange: ServerChange }).serverChange.release());

    await waitForScreens(page, WORKSPACE);
    expect(appFile(third, 'server.json').address).toBe(other.base);
    expect(appFile(third, 'connection-events.json')).toBeNull();
    expect(appFile(third, 'client-identity.json').device_id).toBe(identity);
    expect(failureLogs(third)).not.toContain(oldFailures);
    expect(await pageUrl(page)).not.toContain(ticketId);
    await expect(railRow(page)).toHaveCount(0);
    expect(await savedSession(page)).not.toContain('Saved ticket');
    await page.evaluate(() => (location.hash = '#/workspace/chief-of-staff'));
    const words = page.locator('[data-conversation-input]');
    await words.waitFor({ timeout: WAIT_MS });
    await expect(words).toHaveValue('');
    await expect(page.getByText('for the old Chief')).toHaveCount(0);
    expect(await sent()).toEqual(sentBefore);
    await captureSuccess(page, 'desktop-new-server-chief.png');

    // Remove on this Mac: the open page writes as it leaves, and that goes too.
    await words.fill('Draft before Remove');
    await openFile(third, other, otherTicket);
    expect(await keepDecision(page, ticketId)).toHaveLength(4);
    keepFailureLog(third, other.base);
    await page.evaluate(() => addEventListener('pagehide', () => {
      sessionStorage.setItem('written-on-leave', 'x');
      localStorage.setItem('written-on-leave', 'x');
    }));
    await third.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('lock-screen'); });
    expect(appFile(third, 'connection-events.json')).toHaveLength(1);
    expect((await fetch(`${other.base}/api/devices/desktop/${identity}`, { method: 'DELETE' })).ok).toBe(true);
    await expect.poll(cleared, { timeout: WAIT_MS * 2 }).toBe(2);
    await page.waitForURL('regularstaff://setup/#removed');
    await expect(page.locator('body')).toContainText('removed');
    // The same old notification cannot open the screens while Remove erases the app.
    await third.app.evaluate(() =>
      (globalThis as { shownNotifications?: RecordedNotification[] }).shownNotifications![0]!.emit('click'));
    await page.waitForTimeout(1_000);
    expect(await pageUrl(page)).toBe('regularstaff://setup/#removed');
    expect(await keptByScreens(third)).toEqual(NOTHING_KEPT);
    await third.app.evaluate(() => (globalThis as unknown as { serverChange: ServerChange }).serverChange.release());
    // The app shows its own page last. A load by this test before that would cut it off.
    await page.waitForURL('regularstaff://setup/#removed');
    await expect.poll(() => failureLogs(third), { timeout: WAIT_MS }).toEqual([]);
    for (const name of ['server.json', 'last_session.json', 'connection-events.json'])
      expect(appFile(third, name), name).toBeNull();
    expect(appFile(third, 'client-identity.json')?.device_id).not.toBe(identity);

    // With no window open, as on a Mac after its window closes, only the notification stream hears Remove.
    await third.app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0]!.loadURL('regularstaff://setup/'); });
    await leaveHello(page);
    await openAddressForm(page);
    await page.fill('#address', other.base);
    await page.click('#connect');
    await waitForScreens(page, WORKSPACE);
    const next = appFile(third, 'client-identity.json').device_id;
    await third.app.evaluate(({ app, BrowserWindow }) => {
      app.removeAllListeners('window-all-closed');
      app.on('window-all-closed', () => {});
      BrowserWindow.getAllWindows()[0]!.close();
    });
    const setup = third.app.waitForEvent('window', { timeout: 40_000 });
    expect((await fetch(`${other.base}/api/devices/desktop/${next}`, { method: 'DELETE' })).ok).toBe(true);
    // The stream ends at its next keep-alive. Drop it now, so the app connects again and hears the refusal.
    await third.app.evaluate(() => (globalThis as unknown as { serverChange: ServerChange }).serverChange.dropStream());
    await (await setup).waitForURL('regularstaff://setup/#removed');
    expect(appFile(third, 'server.json')).toBeNull();
  } finally {
    await third.app.close();
  }
});
