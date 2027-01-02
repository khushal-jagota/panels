// Sharing and changing servers through the app's real steps: the Tailscale tool, the home's API
// and the data folder. Each case can lose a person's own Tailscale entry, their way into the home
// or their drafts. Electron and the Tailscale tool are stand-ins, and the homes are fictional
// servers of this test. Nothing here reaches the real Tailscale or a real home.
const assert = require('node:assert/strict');
const { test, after, beforeEach } = require('node:test');
const { once } = require('node:events');
const { createServer } = require('node:http');
const Module = require('node:module');
const { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const folder = mkdtempSync(join(tmpdir(), 'regular-staff-home-sharing-'));
const SHARED = 'https://mira-air.tail3f9c2.ts.net';
const LOGIN = 'mira@example.com';
/** Which local server answers at a Tailscale address. Tailscale adds the login there. */
const tailnet = new Map();
const cleared = [];
/** Clears the opened files. A test can hold it. */
let clearFiles = async () => {};
/** Whether each request to a home may use a copy of an opened file. */
const copies = [];
/** Node freezes the headers of an answer. Electron does not. */
const open = async (url, init) => { const answer = await fetch(url, init); return new Response(answer.body, answer); };
const electron = {
  app: { getPath: () => folder, getVersion: () => '0.0.0' },
  net: {
    fetch: async (url, init = {}) => {
      const { origin, pathname } = new URL(url);
      copies.push(init.cache);
      if (!origin.endsWith('.ts.net')) return open(url, init);
      const home = tailnet.get(origin);
      if (!home) throw new Error('net::ERR_CONNECTION_REFUSED');
      // Tailscale itself answers for a home that is down.
      if (typeof home === 'number') return new Response('', { status: home });
      return open(`${home}${pathname}`, { ...init, headers: { ...init.headers, 'tailscale-user-login': LOGIN, 'x-name': origin } });
    },
  },
  netLog: {}, powerMonitor: { on() {} }, Notification: class {},
  protocol: { handle() {} },
  session: { defaultSession: {
    clearCache: () => clearFiles(),
    clearStorageData: async (options) => { cleared.push(options); },
    webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {}, onCompleted() {}, onErrorOccurred() {} },
  } },
};
const load = Module._load;
const macName = 'Khushal’s MacBook Pro 中文'.padEnd(79, 'x') + '💻';
Module._load = (name, parent, ...rest) => {
  if (name === 'electron') return electron;
  const mod = load(name, parent, ...rest);
  if (parent?.filename.endsWith('/client_identity.js')) {
    if (name === 'node:os') return { ...mod, hostname: () => macName + 'extra' };
    if (name === 'node:child_process') return { ...mod, execFileSync: () => macName + 'extra' };
  }
  return mod;
};
const built = (name) => require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, name));
// The waits of a real run take minutes. Here each one ends at once.
const timers = require('node:timers/promises');
let clock = 0;
timers.setTimeout = async (ms) => { clock += ms; };
performance.now = () => clock;

// The stand-in Tailscale tool answers from a file, and writes down each command.
const toolState = join(folder, 'tailscale-state.json');
const toolCalls = join(folder, 'tailscale-calls.txt');
const tool = join(folder, 'tailscale');
writeFileSync(tool, `#!${process.execPath}
const fs = require('node:fs');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(toolState)}, 'utf8'));
const args = process.argv.slice(2).join(' ');
fs.appendFileSync(${JSON.stringify(toolCalls)}, args + '\\n');
if (state.warning) console.error(state.warning);
if (args === 'status --json') console.log(JSON.stringify(state.status));
else if (args === 'serve status --json') { process.stdout.write(state.serve); process.exitCode = state.serveCode ?? 0; }
else if (!args.startsWith('serve --bg --https=443 http://127.0.0.1:')) process.exitCode = 9;
`, { mode: 0o700 });
process.env.REGULAR_STAFF_TAILSCALE_CLI = tool;

const { shareHome } = built('home_sharing.js');
const { macSharingSteps } = built('home_sharing_mac.js');
const { offersServer, storeServerAddress, serverAddress } = built('server_address.js');
const { forgetLastSession } = built('last_session.js');
const { renamedHome, switchServer, saidRemovedAt, moveToSharedAddress, compareServer, liveServerAddress, serverLost } = built('server_change.js');
const { findTailscaleHomes } = built('tailscale_homes.js');
const { forward, handleAppScheme, isForTheAppAlone } = built('app_scheme.js');

const status = {
  BackendState: 'Running',
  Self: { DNSName: 'mira-air.tail3f9c2.ts.net.', UserID: 7 },
  User: { 7: { LoginName: LOGIN } },
  CertDomains: ['mira-air.tail3f9c2.ts.net'],
  CurrentTailnet: { MagicDNSEnabled: true },
};
const tailscale = (state) => { writeFileSync(toolState, JSON.stringify({ status, serve: 'null', ...state })); writeFileSync(toolCalls, ''); };
const served = () => readFileSync(toolCalls, 'utf8').split('\n').filter((line) => line.startsWith('serve --bg')).length;
const entry = (proxy, name = 'mira-air') => ({ TCP: { 443: { HTTPS: true } }, Web: { [`${name}.tail3f9c2.ts.net:443`]: { Handlers: { '/': { Proxy: proxy } } } } });
/** This Mac after a new name in Tailscale. The entry of the old name stays. */
const RENAMED = 'https://mira-studio.tail3f9c2.ts.net';
const studio = { ...status, Self: { DNSName: 'mira-studio.tail3f9c2.ts.net.', UserID: 7 }, CertDomains: ['mira-studio.tail3f9c2.ts.net'] };
const stored = (name) => (existsSync(join(folder, name)) ? JSON.parse(readFileSync(join(folder, name), 'utf8')) : null);

const servers = [];
/** A home as the Mac app sees it: who the owner is, its shared address and its identity. */
async function home({ id, trusts = null, onSettings } = {}) {
  const state = { id, trusts, asked: 0, messages: [], linkStatus: 200, fileStatus: 200 };
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += part;
    const answer = (code, body) => response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const refuse = (code, message) => answer(400, { error: { code, message } });
    if (request.headers['x-regular-staff-client'] && JSON.parse(request.headers['x-regular-staff-client']).device_id === state.removed)
      return answer(410, { error: { code: 'device_removed', message: 'Removed.' } });
    if (state.movedTo) {
      const location = { server_id: state.id, move_number: 0, server_url: state.movedTo, state: 'moved' };
      response.setHeader('x-regular-staff-server-location', Buffer.from(JSON.stringify(location)).toString('base64url'));
      return answer(503, location);
    }
    // A shared home answers only to its own name.
    if (state.trusts && request.headers['x-name'] && request.headers['x-name'] !== state.trusts.origin) return answer(403, { error: { code: 'agent_forbidden', message: 'This home does not answer to the name.' } });
    if (request.url === '/api/devices') return answer(200, JSON.parse(request.headers['x-regular-staff-client']));
    if (request.url === '/api/meta') return answer(200, { app_sha: 'a'.repeat(40) });
    if (request.url === '/api/messages') { if (request.method === 'POST') state.messages.push(text); return answer(200, {}); }
    if (request.url.startsWith('/files/')) return answer(state.fileStatus, {});
    if (request.url === '/api/server-link') await state.held;
    if (request.url === '/api/server-link' && state.linkStatus !== 200) return answer(state.linkStatus, { error: { code: 'other', message: 'Update the app.' } });
    if (request.url === '/api/server-link') return state.id ? answer(200, { server_id: state.id, move_number: state.move ?? 0, state: 'active' }) : answer(404, {});
    const owner = !state.trusts || request.headers['tailscale-user-login'] === state.trusts.login;
    if (request.url === '/api/machines/home-address' && request.method === 'GET') return answer(200, { home_address: state.trusts?.origin ?? null });
    // It reads the same Tailscale as the app, and needs no owner.
    if (request.url === '/api/machines/home-address/renamed' && state.trusts) {
      if (state.refusesName) return refuse('validation', 'Regular Staff could not read this Mac’s name in Tailscale.');
      const { status: mac } = JSON.parse(readFileSync(toolState, 'utf8'));
      if (mac.User[7].LoginName !== state.trusts.login) return answer(400, { error: { code: 'validation', message: 'Another account.', detail: { trusted_login: state.trusts.login } } });
      state.trusts = { ...state.trusts, origin: JSON.parse(text).origin };
      return answer(200, { restarting: true });
    }
    if (!owner) return refuse('agent_forbidden', 'Only the owner can do this');
    if (request.url === '/api/machines/join-command') return refuse('validation', 'A join command requires a machine name');
    if (request.url !== '/api/machines/home-address') return answer(404, {});
    state.asked += 1;
    if (state.trusts) return refuse('validation', 'This home already trusts a Tailscale login. Change it in its config file.');
    const wanted = JSON.parse(text);
    if (onSettings) return onSettings({ state, wanted, response, refuse });
    state.trusts = wanted;
    answer(200, { restarting: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  return { address: `http://127.0.0.1:${server.address().port}`, state };
}
after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } rmSync(folder, { recursive: true, force: true }); });

/** Change the server while the clear of the opened files hangs. `look` sees what the Mac has then. */
async function duringClear(change, look) {
  let finish, ended = false;
  const started = new Promise((resolve) => {
    clearFiles = () => new Promise((done) => { finish = done; resolve(); });
  });
  const changed = change().finally(() => { ended = true; });
  await started;
  await new Promise(setImmediate);
  look();
  assert.equal(ended, false, 'the change waits for the clear');
  finish();
  clearFiles = async () => {};
  return changed;
}

let reopened = 0;
const host = { sharing: () => false, updating: () => false, screensOpen: () => true, leaveScreens: async () => {}, changeCounted: () => {}, changed: () => {}, reopen: () => { reopened += 1; } };
beforeEach(() => { tailnet.clear(); cleared.length = 0; reopened = 0; rmSync(join(folder, 'home_sharing.json'), { force: true }); tailscale({}); });

/** Share the home at `address`, which the app holds, and which Tailscale then reaches. */
const share = (address, asked = true) => {
  storeServerAddress(address);
  tailnet.set(SHARED, address);
  return shareHome(macSharingSteps(address, 'iphone', (origin) => moveToSharedAddress(origin, host)), asked);
};

test('a screen request carries the Mac name through HTTP with the last emoji intact', async () => {
  const mac = await home({ id: 'home' });
  handleAppScheme({ compare: () => compareServer(host), lost: serverLost });
  await switchServer(mac.address, host);
  const url = new URL('regularstaff://app/api/devices');
  const response = await forward(new Request(url), url);
  assert.equal((await response.json()).name, macName);
});

test('sharing runs on an empty Tailscale configuration, also with a warning on the error output', async () => {
  for (const state of [{}, { serve: '{}', warning: 'Warning: client version differs from the server' }]) {
    tailscale(state);
    const mac = await home({ id: 'home' });
    assert.deepEqual(await share(mac.address), { kind: 'shared', address: SHARED });
    assert.equal(served(), 1);
    assert.equal(serverAddress(), SHARED);
    assert.deepEqual(mac.state.trusts, { login: LOGIN, origin: SHARED });
  }
});

test("sharing never replaces the person's own Tailscale entry, and stops when it cannot read it", async () => {
  const other = 'http://127.0.0.1:3000';
  for (const state of [
    { serve: JSON.stringify(entry(other)), warning: 'Warning: client version differs from the server' },
    { serve: JSON.stringify({ Foreground: { session1: entry(other) } }) },
    // An entry under another name of this Mac, which is not the home's old one.
    { serve: JSON.stringify(entry(other, 'mira-old')) },
    { serve: '', serveCode: 1, warning: 'failed to connect to local Tailscale service' },
    { serve: '{}', serveCode: 1 },
    { serve: 'not JSON' },
  ]) {
    tailscale(state);
    rmSync(join(folder, 'home_sharing.json'), { force: true });
    const mac = await home({ id: 'home' });
    const result = await share(mac.address);
    assert.equal(result.kind, 'problem', JSON.stringify(state));
    assert.equal(served(), 0, JSON.stringify(state));
    assert.equal(mac.state.trusts, null, 'the home did not change');
    assert.equal(stored('home_sharing.json'), null);

    // A run that continues after the home changed reads the entries again.
    mac.state.trusts = { login: LOGIN, origin: SHARED };
    writeFileSync(join(folder, 'home_sharing.json'), JSON.stringify({ login: LOGIN, origin: SHARED, home: mac.address, purpose: 'iphone' }));
    const resumed = await share(mac.address, false);
    assert.equal(resumed.kind, 'problem', JSON.stringify(state));
    assert.equal(resumed.changed, true);
    assert.equal(served(), 0, JSON.stringify(state));
    assert.notEqual(stored('home_sharing.json'), null, 'the plan stays for the next try');
  }
});

test('a lost answer keeps the plan, and sharing continues once the home shows that it took the settings', async () => {
  const lost = await home({ id: 'home', onSettings: ({ state, wanted, response }) => { state.trusts = wanted; response.destroy(); } });
  assert.deepEqual(await share(lost.address), { kind: 'shared', address: SHARED });

  // The home took the settings before, and refuses the second request for that reason only.
  const again = await home({ id: 'home', onSettings: ({ state, wanted, refuse }) => { state.trusts = wanted; refuse('validation', 'This home already trusts a Tailscale login.'); } });
  assert.deepEqual(await share(again.address), { kind: 'shared', address: SHARED });

  // No answer and no sign of the settings: say so, and keep the plan for the next try.
  const silent = await home({ id: 'home', onSettings: ({ response }) => response.destroy() });
  assert.deepEqual(await share(silent.address), { kind: 'problem', problem: 'Regular Staff did not confirm the change. Try again.' });
  assert.equal(served(), 2);
  assert.notEqual(stored('home_sharing.json'), null);

  const refused = await home({ id: 'home', onSettings: ({ refuse }) => refuse('validation', 'The Tailscale login is not valid') });
  assert.deepEqual(await share(refused.address), { kind: 'problem', problem: 'The Tailscale login is not valid' });
  assert.equal(stored('home_sharing.json'), null, 'a real refusal forgets the plan');
});

test('a kept plan never shares a home that still accepts this Mac directly without a new question', async () => {
  const mac = await home({ id: 'new home' });
  writeFileSync(join(folder, 'home_sharing.json'), JSON.stringify({ login: LOGIN, origin: SHARED, home: mac.address, purpose: 'iphone' }));
  assert.deepEqual(await share(mac.address, false), { kind: 'ask' });
  assert.equal(mac.state.asked, 0);
  assert.equal(served(), 0);
  assert.equal((await share(mac.address, true)).kind, 'shared');
});

test('sharing moves the app only while it still uses the same home', async () => {
  // Remove, or another way out of this home, while the home restarts.
  const left = await home({ id: 'home', onSettings: ({ state, wanted, response }) => {
    state.trusts = wanted;
    storeServerAddress('https://other.tail3f9c2.ts.net');
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  } });
  assert.equal((await share(left.address)).kind, 'problem');
  assert.equal(served(), 0);
  assert.equal(serverAddress(), 'https://other.tail3f9c2.ts.net');

  // Another server answers this Mac as the owner at the Tailscale address.
  const mac = await home({ id: 'home' });
  const stranger = await home({ id: 'another home' });
  storeServerAddress(mac.address);
  tailnet.set(SHARED, stranger.address);
  const result = await shareHome(macSharingSteps(mac.address, 'iphone', (origin) => moveToSharedAddress(origin, host)), true);
  assert.equal(result.kind, 'problem');
  assert.equal(serverAddress(), mac.address);
});

test('a change of server waits while sharing runs', async () => {
  const [first, second] = [await home({ id: 'first' }), await home({ id: 'second' })];
  await switchServer(first.address, host);
  const result = await switchServer(second.address, { ...host, sharing: () => true });
  assert.deepEqual(result, { ok: false, problem: 'Sharing is still running. Wait for it to finish, then change the server.' });
  assert.equal(serverAddress(), first.address);
});

test('a home on this Mac that trusts only Tailscale is used at the address it gives', async () => {
  const mac = await home({ id: 'home', trusts: { login: LOGIN, origin: SHARED } });
  const offer = { ok: false, canContinueSharing: true, problem: 'This Regular Staff works only through Tailscale, but it does not answer there. Continue sharing to use it.' };
  const before = serverAddress();
  assert.deepEqual(await switchServer(mac.address, host), offer, 'its address does not answer');
  const stranger = await home({ id: 'another home' });
  tailnet.set(SHARED, stranger.address);
  assert.deepEqual(await switchServer(mac.address, host), offer, 'another home answers there');
  assert.equal(stored('home_sharing.json'), null, 'the person has not agreed yet');
  assert.equal(serverAddress(), before);
  tailscale({ status: { ...status, BackendState: 'Stopped' } });
  assert.deepEqual(await switchServer(mac.address, host, true), { ok: false, problem: 'This Regular Staff is shared through Tailscale. Open Tailscale, sign in, then try again.' });
  tailnet.set(SHARED, mac.address);
  assert.deepEqual(await switchServer(mac.address, host), { ok: true, address: SHARED });
  assert.equal(serverAddress(), SHARED);

  // The person removed this Mac, or changed the server, before sharing finished. No plan is left.
  // This home also has the name that Tailscale writes as 127.0.0.1.
  tailscale({ serve: JSON.stringify(entry(mac.address)) });
  tailnet.clear();
  const named = mac.address.replace('127.0.0.1', 'localhost');
  assert.deepEqual(await switchServer(named, host, true), { ok: true, address: named });
  assert.deepEqual(stored('home_sharing.json'), { login: LOGIN, origin: SHARED, home: named, purpose: 'computer' });
  assert.deepEqual(await share(named, false), { kind: 'shared', address: SHARED });
  assert.equal(served(), 1);
});

test('a removed Mac says so when it connects again, and the next try joins as a new device', async () => {
  const [used, removing] = [await home({ id: 'used' }), await home({ id: 'removing' })];
  await switchServer(used.address, host);
  const before = stored('client-identity.json').device_id;
  removing.state.removed = before;
  // The search on Tailscale and the check for a home on this Mac still offer it.
  const address = 'https://mira-server.tail3f9c2.ts.net';
  tailnet.set(address, removing.address);
  const found = await findTailscaleHomes({ ...status, Peer: {
    a: { DNSName: 'mira-server.tail3f9c2.ts.net.', Online: true, UserID: status.Self.UserID },
    b: { DNSName: 'mira-phone.tail3f9c2.ts.net.', Online: true, UserID: status.Self.UserID },
  } }, offersServer);
  assert.deepEqual(found.homes, [{ name: 'mira-server', address }]);
  assert.equal(await offersServer(removing.address), true);
  assert.equal(saidRemovedAt(removing.address), false, 'the search is not a try to connect');
  assert.match((await switchServer(removing.address, host)).problem, /was removed from this Regular Staff\. Connect again/);
  assert.equal(saidRemovedAt(removing.address), true);
  assert.equal(stored('client-identity.json').device_id, before, 'the server in use still knows this Mac');
  assert.equal(serverAddress(), used.address);
  assert.deepEqual(await switchServer(removing.address, host), { ok: true, address: removing.address });
  assert.notEqual(stored('client-identity.json').device_id, before);
});

test('drafts follow the server, not its address', async () => {
  const mac = await home({ id: 'home', trusts: null });
  await switchServer(mac.address, host);
  cleared.length = 0;

  tailnet.set(SHARED, mac.address);
  assert.equal((await switchServer(SHARED, host)).ok, true);
  assert.equal(cleared.length, 0, 'the same home at a new address keeps its drafts');

  const next = await home({ id: 'another home' });
  const change = await duringClear(() => switchServer(next.address, host), () => {
    assert.equal(serverAddress(), SHARED);
    assert.equal(stored('last_session.json').id, 'home');
  });
  assert.equal(change.ok, true);
  await switchServer(SHARED, host);
  cleared.length = 0;
  tailnet.set(SHARED, next.address);
  assert.equal((await switchServer(SHARED, host)).ok, true);
  assert.equal(cleared.length, 1, 'a new home at the same address gets none of them');

  // Homes with no identity to compare: the address decides, as before.
  const [old, older] = [await home(), await home()];
  await switchServer(old.address, host);
  cleared.length = 0;
  await switchServer(old.address, host);
  assert.equal(cleared.length, 0);
  await switchServer(older.address, host);
  assert.equal(cleared.length, 1);
});

test('a new home that takes over the address gets no session, and a home that is away loses none', async () => {
  const first = await home({ id: 'home' });
  tailnet.set(SHARED, first.address);
  await switchServer(SHARED, host);
  cleared.length = 0;
  serverLost();
  tailnet.clear();
  assert.equal(await compareServer(host), 'away');
  assert.equal(cleared.length, 0);

  // A restored backup keeps its identity, so it is the same home.
  const restored = await home({ id: 'home' });
  tailnet.set(SHARED, restored.address);
  assert.equal(await compareServer(host), 'same');
  assert.equal(cleared.length, 0);

  const next = await home({ id: 'another home' });
  serverLost();
  tailnet.set(SHARED, next.address);
  writeFileSync(join(folder, 'home_sharing.json'), JSON.stringify({ login: LOGIN, origin: SHARED, home: SHARED, purpose: 'iphone' }));
  const both = await duringClear(() => Promise.all([compareServer(host), compareServer(host)]),
    () => assert.equal(reopened, 0, 'the screens stay closed until the old opened files are gone'));
  assert.deepEqual(both, ['replaced', 'replaced']);
  assert.equal(cleared.length, 1);
  assert.equal(reopened, 1);
  assert.equal(stored('home_sharing.json'), null);
  assert.equal(await compareServer(host), 'same');
  assert.equal(stored('last_session.json').id, 'another home');

  // A lost session file names no other server. Without the plan, a half-shared home is out of reach.
  forgetLastSession();
  serverLost();
  writeFileSync(join(folder, 'home_sharing.json'), JSON.stringify({ login: LOGIN, origin: SHARED, home: SHARED, purpose: 'iphone' }));
  assert.equal(await compareServer(host), 'replaced');
  assert.equal(stored('home_sharing.json').home, SHARED);
});

test('a message never goes to a server that took over the address or did not say who it is', async () => {
  handleAppScheme({ compare: () => compareServer(host), lost: serverLost });
  const url = new URL('regularstaff://app/api/messages');
  const read = () => forward(new Request(url), url);
  const send = (body) => forward(new Request(url, { method: 'POST', body, duplex: 'half' }), url);
  // Tailscale still answers for a home that is down, so no request fails.
  for (const status of [502, 503, 504]) {
    const mac = await home({ id: 'home' });
    tailnet.set(SHARED, mac.address);
    await switchServer(SHARED, host);
    assert.equal((await send('first')).status, 200);
    tailnet.set(SHARED, status);
    assert.equal((await send('waiting')).status, status);
    const next = await home({ id: 'another home' });
    tailnet.set(SHARED, next.address);
    assert.equal((await send('waiting')).type, 'error');
    assert.deepEqual(next.state.messages, []);
    assert.deepEqual(mac.state.messages, ['first']);
  }

  // A server that moved refused the message. The page sees a lost server, so it keeps the message.
  const left = await home({ id: 'home' });
  tailnet.set(SHARED, left.address);
  await switchServer(SHARED, host);
  left.state.movedTo = 'https://new.tail3f9c2.ts.net';
  const arrived = await home({ id: 'home' });
  arrived.state.move = 1;
  tailnet.set(left.state.movedTo, arrived.address);
  assert.equal((await send('waiting')).type, 'error');
  while (serverAddress() === SHARED) await new Promise(setImmediate);
  assert.equal((await send('waiting')).status, 200);
  assert.deepEqual([left.state.messages, arrived.state.messages], [[], ['waiting']]);

  // The live connection compares each time: after sleep, no request has failed yet.
  const mac = await home({ id: 'home' });
  tailnet.set(SHARED, mac.address);
  await switchServer(SHARED, host);
  assert.equal(await liveServerAddress(host), SHARED);
  tailnet.clear();
  assert.equal(await liveServerAddress(host), null, 'nothing answers');

  // An answer from before a sleep says nothing of the server that answers after it.
  const next = await home({ id: 'another home' });
  const asleep = async () => {
    tailnet.set(SHARED, mac.address);
    await switchServer(SHARED, host);
    let answer;
    mac.state.held = new Promise((resolve) => { answer = resolve; });
    serverLost();
    const early = [send('waiting'), liveServerAddress(host)];
    serverLost();
    return async () => { answer(); return (await Promise.all(early)).map((result) => result?.type ?? result); };
  };
  let late = await asleep();
  tailnet.set(SHARED, next.address);
  assert.deepEqual(await late(), ['error', null]);
  // A request that still hangs does not hold the new connection.
  late = await asleep();
  const back = await home({ id: 'home' });
  tailnet.set(SHARED, back.address);
  assert.equal(await liveServerAddress(host), SHARED);
  serverLost();
  tailnet.set(SHARED, next.address);
  assert.equal(await compareServer(host), 'replaced');
  assert.deepEqual(await late(), ['error', null], 'the session that wrote it is deleted');
  assert.deepEqual(next.state.messages, []);
  tailnet.set(SHARED, mac.address);
  await switchServer(SHARED, host);

  // A server that answers without its identity can be another one. Reads still show its answer.
  // One that needs a newer app (426) refuses the live connection itself, which shows the update
  // prompt, and it decides on each update action. The stand-in home has none, so it answers 404.
  const update = new URL('regularstaff://app/api/updates/attempts/one/machines/two/retry');
  const silent = await home({ id: 'another home' });
  tailnet.set(SHARED, silent.address);
  for (const [status, live, action] of [[500, null, 0], [426, SHARED, 404]]) {
    silent.state.linkStatus = status;
    assert.equal(await liveServerAddress(host), live);
    assert.equal((await forward(new Request(update, { method: 'POST' }), update)).status, action);
    assert.equal((await send('waiting')).type, 'error');
    assert.equal((await read()).status, 200);
    assert.deepEqual(silent.state.messages, []);
  }

  tailnet.set(SHARED, mac.address);
  assert.equal((await send('waiting')).status, 200);
  assert.deepEqual(mac.state.messages, ['waiting']);

  // Something else at the address, such as Tailscale with nothing behind it, has no identity at all.
  const nothing = await home();
  tailnet.set(SHARED, nothing.address);
  assert.equal(await liveServerAddress(host), null);
  // Only the person can choose it. Then it is another server, and it works as each other one.
  cleared.length = 0;
  assert.equal((await switchServer(SHARED, host)).ok, true);
  assert.equal(cleared.length, 1);
  assert.equal(await liveServerAddress(host), SHARED);

  // An update gives an old home its identity. A full disk cannot keep it, and stops nothing.
  forgetLastSession();
  const updated = await home();
  tailnet.set(SHARED, updated.address);
  await switchServer(SHARED, host);
  updated.state.id = 'home';
  mkdirSync(join(folder, 'last_session.json.next'));
  try {
    serverLost();
    assert.equal(await compareServer(host), 'same');
    assert.equal((await send('waiting')).status, 200);
    tailnet.set(SHARED, silent.address);
    silent.state.linkStatus = 200;
    assert.equal(await liveServerAddress(host), null, 'the app still knows whose session it is');
  } finally { rmSync(join(folder, 'last_session.json.next'), { recursive: true }); }
});

test('only a file of a home that says who it is may come from a copy', async () => {
  handleAppScheme({ compare: () => compareServer(host), lost: serverLost });
  const read = async (path, init) => {
    const url = new URL(`regularstaff://app${path}`);
    await forward(new Request(url, init), url);
    return copies.at(-1);
  };
  const page = '/files/tickets/one/artifacts/page.html';
  const known = await home({ id: 'home' });
  tailnet.set(SHARED, known.address);
  await switchServer(SHARED, host);
  assert.equal(await read(page), 'no-cache', 'the home is asked on each open');
  for (const [path, init] of [['/api/messages'], ['/files/../api/messages'], [page, { method: 'HEAD' }], [page, { headers: { range: 'bytes=0-' } }]])
    assert.equal(await read(path, init), 'no-store', path);
  let clears = 0;
  clearFiles = async () => { clears += 1; };
  for (const [status, times] of [[404, 0], [401, 1]]) {
    known.state.fileStatus = status;
    await read(page);
    assert.equal(clears, times, `after ${status}`);
  }
  clearFiles = async () => {};
  known.state.linkStatus = 500;
  serverLost();
  assert.equal(await read(page), 'no-store', 'it no longer says who it is');

  const old = await home();
  tailnet.set(SHARED, old.address);
  await switchServer(SHARED, host);
  assert.equal(await read(page), 'no-store', 'a home without an identity');
});

test('a change to a server that does not say who it is keeps the session', async () => {
  const mac = await home({ id: 'home' });
  await switchServer(mac.address, host);
  cleared.length = 0;
  tailnet.set(SHARED, mac.address);
  for (const [status, problem] of [
    [426, 'Update the app.'],
    [500, 'The server did not say which one it is. Try again.'],
  ]) {
    mac.state.linkStatus = status;
    assert.deepEqual(await switchServer(SHARED, host), { ok: false, problem });
    assert.equal(cleared.length, 0);
    assert.equal(serverAddress(), mac.address);
  }
});

test('trying again keeps the way back into a home that restarts late', async () => {
  let taken = null;
  const mac = await home({ id: 'home', onSettings: ({ wanted, response }) => { taken = wanted; response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); } });
  assert.equal((await share(mac.address)).problem, 'Regular Staff did not confirm the change. Try again.');
  tailscale({ status: { ...status, BackendState: 'Stopped' } });
  assert.equal((await share(mac.address)).problem, 'Tailscale is not on. Open Tailscale, sign in, and try again.');
  // Without the plan, the app opens the screens at an address where nothing can be saved.
  assert.deepEqual(stored('home_sharing.json'), { login: LOGIN, origin: SHARED, home: mac.address, purpose: 'iphone' });
  mac.state.trusts = taken;
  tailscale({});
  assert.deepEqual(await share(mac.address, false), { kind: 'shared', address: SHARED });
});

test('sharing does not continue under another account, and asks before it uses a new Mac name', async () => {
  const mac = await home({ id: 'home', trusts: { login: LOGIN, origin: SHARED } });
  writeFileSync(join(folder, 'home_sharing.json'), JSON.stringify({ login: LOGIN, origin: SHARED, home: mac.address, purpose: 'iphone' }));
  const work = { ...status, User: { 7: { LoginName: 'work@example.com' } } };
  const account = { kind: 'problem', changed: true, problem: `Sharing started with the Tailscale account ${LOGIN}. Sign in to Tailscale with that account, then try again.` };
  tailscale({ status: work });
  assert.deepEqual(await share(mac.address, false), account);
  // A new plan has the account of now. The home knows which one it trusts, and the next try uses it.
  rmSync(join(folder, 'home_sharing.json'));
  tailnet.clear();
  assert.equal((await switchServer(mac.address, host, true)).ok, true);
  assert.deepEqual(await share(mac.address, false), account);
  assert.equal(stored('home_sharing.json').login, LOGIN);
  assert.equal(served(), 0);
  // No old entry exists yet, so the kept plan says that this Mac shares the home.
  tailscale({ status: studio });
  const rename = { home: mac.address, from: SHARED, to: RENAMED };
  assert.deepEqual(await share(mac.address, true), { kind: 'renamed', changed: true, rename });
  assert.equal(served(), 0);
  assert.equal(mac.state.trusts.origin, SHARED);
  tailnet.clear();
  assert.deepEqual((await switchServer(mac.address, host)).rename, rename);
  tailscale({});
  assert.deepEqual(await share(mac.address, false), { kind: 'shared', address: SHARED });
});

test('a renamed Mac keeps its home and its drafts, and only proof of the same home keeps them', async () => {
  const shared = async (id) => {
    const mac = await home({ id, trusts: { login: LOGIN, origin: SHARED } });
    tailnet.set(SHARED, mac.address);
    assert.equal((await switchServer(SHARED, host)).ok, true);
    cleared.length = 0;
    return mac;
  };
  /** Tailscale has the new name, so the old address is dead. */
  const rename = (mac, state = {}) => {
    tailscale({ status: studio, serve: JSON.stringify(entry(mac.address)), ...state });
    tailnet.clear();
    tailnet.set(RENAMED, mac.address);
    serverLost();
  };
  const continueSharing = (address) => shareHome(macSharingSteps(address, 'rename', (origin) => moveToSharedAddress(origin, host)), false);

  const mac = await shared('home');
  assert.equal(await renamedHome(), null, 'the name did not change');
  // Without a clear answer from Tailscale the app asks nothing. It names the old name, if Tailscale is on.
  for (const [state, problem] of [
    [{ status: { ...studio, BackendState: 'Stopped' } }, /Open Tailscale, sign in/],
    [{ status: { ...studio, Self: { UserID: 7 } } }, process.platform === 'linux' ? /Give this computer that name again/ : /Give this Mac that name again/],
  ]) {
    rename(mac, state);
    assert.equal(await renamedHome(), null, JSON.stringify(state));
    const answer = await switchServer(mac.address, host);
    assert.equal(answer.rename, undefined, JSON.stringify(state));
    assert.match(answer.problem, problem);
  }
  const question = { home: mac.address, from: SHARED, to: RENAMED };
  // A new install of Tailscale has no old entry. Then the home is at the usual address, or the person gives it.
  rename(mac, { serve: 'null' });
  assert.equal(await renamedHome(), null, 'nothing answers at the usual address');
  assert.deepEqual((await switchServer(mac.address, host)).rename, question);
  process.env.REGULAR_STAFF_LOCAL_SERVER_ADDRESS = mac.address;
  assert.deepEqual(await renamedHome(), question);
  // A tunnel to the home of another device, which is away.
  rename(mac, { serve: 'null', status: { ...studio, Peer: { a: { DNSName: 'mira-air.tail3f9c2.ts.net.' } } } });
  assert.equal(await renamedHome(), null);
  delete process.env.REGULAR_STAFF_LOCAL_SERVER_ADDRESS;

  // Another Mac with its own home took the old name. The app compares first, as at each start and
  // for each live connection, and must not clear the drafts before it asks.
  rename(mac);
  const other = await home({ id: 'another home' });
  tailnet.set(SHARED, other.address);
  assert.equal(await compareServer(host), 'away');
  assert.equal(await liveServerAddress(host), null);
  assert.deepEqual([cleared.length, reopened], [0, 0]);
  assert.deepEqual(await renamedHome(), question);
  // That home moved on. Its answer is not about this session, so the question stays.
  other.state.movedTo = 'https://mira-far.tail3f9c2.ts.net';
  serverLost();
  assert.equal(await compareServer(host), 'unknown');
  assert.deepEqual(await renamedHome(), question);
  // This Mac has a new name, but the home left it. Then the answer is the new address, not the name.
  mac.state.movedTo = 'https://mira-new.tail3f9c2.ts.net';
  const arrived = await home({ id: 'home', trusts: { login: LOGIN, origin: mac.state.movedTo } });
  arrived.state.move = 1;
  tailnet.set(mac.state.movedTo, arrived.address);
  assert.equal(await renamedHome(), null);
  const left = await switchServer(mac.address, host);
  assert.deepEqual([left.movedTo, left.rename], [mac.state.movedTo, undefined]);
  assert.equal(cleared.length, 0);
  mac.state.movedTo = undefined;

  rename(mac);
  assert.deepEqual(await renamedHome(), question);
  assert.deepEqual((await switchServer(mac.address, host)).rename, question, 'the same question for "this Mac" in setup');
  assert.equal(serverAddress(), SHARED, 'the person has not agreed yet');
  assert.equal(mac.state.trusts.origin, SHARED);

  assert.equal(isForTheAppAlone('/api/machines/%68ome-address/renamed'), true, 'no artifact asks through the app');

  // The home refuses the new name. The old name always works again.
  mac.state.refusesName = true;
  assert.equal((await switchServer(mac.address, host, true)).ok, true);
  const refused = await continueSharing(mac.address);
  assert.match(refused.problem, process.platform === 'linux'
    ? /could not read this Mac’s name in Tailscale\. Try again\. If that does not help, give this computer its old name, mira-air, again in Tailscale/
    : /could not read this Mac’s name in Tailscale\. Try again\. If that does not help, give this Mac its old name, mira-air, again in Tailscale/);
  assert.equal(served(), 0);
  tailscale({ serve: JSON.stringify(entry(mac.address)) });
  tailnet.set(SHARED, mac.address);
  assert.deepEqual(await continueSharing(mac.address), { kind: 'shared', address: SHARED });

  mac.state.refusesName = false;
  rename(mac);
  assert.equal((await switchServer(mac.address, host, true)).ok, true);
  assert.deepEqual(await continueSharing(mac.address), { kind: 'shared', address: RENAMED });
  assert.equal(serverAddress(), RENAMED);
  assert.deepEqual(mac.state.trusts, { login: LOGIN, origin: RENAMED });
  assert.equal(served(), 1);
  assert.equal(stored('home_sharing.json'), null);
  assert.equal(await compareServer(host), 'same');
  assert.equal(cleared.length, 0, 'the repair keeps the drafts');

  // Another Mac finds the renamed home. It keeps them only when the same home answers there.
  for (const [id, clears] of [['far home', 0], ['new home', 1]]) {
    const far = await shared('far home');
    far.state.id = id;
    far.state.trusts.origin = RENAMED;
    tailscale({ status: { ...status, Self: { DNSName: 'mira-desk.tail3f9c2.ts.net.', UserID: 7 } } });
    tailnet.clear();
    tailnet.set(RENAMED, far.address);
    serverLost();
    assert.equal(await renamedHome(), null);
    assert.equal((await switchServer(RENAMED, host)).ok, true);
    assert.equal(cleared.length, clears, id);
  }

  // Another home answers on the renamed Mac itself, so the drafts are not its own.
  const own = await shared('home');
  own.state.id = 'new home';
  rename(own);
  assert.equal(await renamedHome(), null);
  assert.equal((await switchServer(own.address, host, true)).ok, true);
  assert.equal(cleared.length, 1);
});
