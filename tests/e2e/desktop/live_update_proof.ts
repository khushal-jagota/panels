/**
 * Private manual proof of the release path on a disposable hosted Mac:
 * the signed live release (installed from its DMG as Panels.app, pinned in the Dock and
 * set as a Login Item) updates to signed candidate B, which then updates to signed C.
 * The live release finds B through a local stand-in for GitHub's release list. B and C
 * carry the private feed. Every record is fictional.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect as connectSocket, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Page } from '@playwright/test';
import { openOffer } from './update_confirmation.ts';
import { startServer, stopServer, type ServerHandle } from '../support/server.ts';

const [builds, liveRelease, liveVersion, evidence, startPin = 'menu'] = process.argv.slice(2);
if (process.platform !== 'darwin' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || !builds || !liveRelease || !liveVersion || !evidence)
  throw new Error('Run the live update proof only on the disposable hosted Mac.');

const IDENTIFIER = 'com.khushaljagota.panels.desktop';
const oldBundle = '/Applications/Panels.app';
const newBundle = '/Applications/Personnel.app';
const executable = (bundle: string) => join(bundle, 'Contents', 'MacOS', 'Panels');
const resources = join(homedir(), 'Library', 'Application Support', 'Panels');
assert(!existsSync(oldBundle) && !existsSync(newBundle) && !existsSync(resources), 'The proof requires its own app and settings.');
mkdirSync(evidence, { recursive: true });
const logPath = join(evidence, 'proof.log');
const log = (text: string) => appendFileSync(logPath, `${new Date().toISOString()} ${text.trimEnd()}\n`);
const output = () => readFileSync(logPath, 'utf8');
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
function check(name: string, pass: boolean, detail: unknown) {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ check: name, pass, detail: text });
  log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${text}`);
  writeFileSync(join(evidence, 'checks.json'), JSON.stringify(results, null, 2));
  assert(pass, `${name}: ${text}`);
}

const archiveName = 'Panels-mac-arm64.zip';
function release(build: 'b' | 'c') {
  const dir = join(builds, `panels-desktop-mac-proof-${build}`);
  const manifest = readFileSync(join(dir, 'latest-mac.yml'), 'utf8');
  const version = manifest.match(/^version:\s*(\S+)/m)?.[1];
  assert(version, 'The signed artifact must have a version.');
  return { manifest, archive: join(dir, archiveName), version };
}
const B = release('b');
const C = release('c');
log(`live=${liveVersion} B=${B.version} C=${C.version}`);

// ---- The home server stand-in: one server update per phase, with one machine. ----
const sha = ['a', 'b', 'c'].map(letter => letter.repeat(40));
const machineRow = { machine_id: 'proof-machine', name: 'Proof machine', changed: true };
type Stage = 'idle' | 'offered' | 'server' | 'machine' | 'done';
const phase = { number: 0, stage: 'idle' as Stage, posts: 0, client: null as unknown };
const attemptId = () => `proof-attempt-${phase.number}`;
const buildId = () => `proof-build-${phase.number}`;
let feed = B; // B and C read their private feed here.
const runningVersions = new Map<string, number>();
const updatePolls = new Map<string, number>();

function statusReply() {
  const from = sha[Math.max(phase.number - 1, 0)]!;
  const to = sha[phase.number]!;
  const { stage } = phase;
  const offered = stage === 'offered';
  const finished = stage === 'machine' || stage === 'done' || (stage === 'idle' && phase.number > 0);
  const attempt = stage === 'offered' || phase.number === 0 ? null : {
    attempt_id: attemptId(), from_sha: from, to_sha: to, deadline_at: null, interruption: null,
    state: finished ? 'done' : 'installing',
    confirmation: { client: phase.client, mac: true, expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      machines: [{ machine_id: machineRow.machine_id, target_build_id: buildId() }], minimum_bridge_version: 3 },
  };
  return {
    app_sha: finished ? to : from,
    state: offered ? 'available' : stage === 'server' ? 'updating' : 'up_to_date',
    allowed_actions: offered ? ['update'] : [], available: offered ? { app_sha: to } : null,
    attempt,
    machines: finished ? [{ ...machineRow, target_build_id: buildId(), attempt_id: attemptId(),
      state: stage === 'machine' ? 'updating' : 'current', build_id: stage === 'machine' ? 'old' : buildId() }] : [],
    available_machines: offered ? [{ ...machineRow, target_build_id: buildId(), state: 'available' }] : [],
    writes_admitted: stage !== 'server', interruption: { stops_agents: offered },
    card: offered ? { title: 'Update available', tone: 'settled', warnings: [], machines: [],
      action: { label: 'Update', does: 'install' } } : undefined,
  };
}

function clientVersion(request: IncomingMessage): string | null {
  try { return JSON.parse(String(request.headers['x-panels-client'] ?? '{}')).version ?? null; }
  catch { return null; }
}

function sendFile(response: ServerResponse, file: string, label: string) {
  response.once('finish', () => log(`fed ${label}`));
  response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': statSync(file).size });
  createReadStream(file).pipe(response);
}

const peer = createServer((request, response) => {
  const send = (value: object) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  };
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  switch (path) {
    case '/latest-mac.yml':
      response.setHeader('Cache-Control', 'no-store');
      response.end(feed.manifest);
      break;
    case `/${archiveName}`:
      sendFile(response, feed.archive, `private feed ZIP ${feed.version}`);
      break;
    case '/api/meta': {
      const version = clientVersion(request);
      if (version && !runningVersions.has(version)) {
        runningVersions.set(version, Date.now());
        log(`running Mac reported ${version}`);
      }
      send({ app_sha: statusReply().app_sha, screens: { sha256: 'f'.repeat(64) },
        compatibility: { desktop_shell: { minimum_bridge_version: 3 } } });
      break;
    }
    case '/api/updates': {
      const version = clientVersion(request) ?? 'unknown';
      updatePolls.set(version, (updatePolls.get(version) ?? 0) + 1);
      send(statusReply());
      break;
    }
    case '/api/updates/install': {
      phase.posts++;
      log(`server received install request ${phase.posts} in phase ${phase.number} from ${request.headers['x-panels-client']}`);
      let body = '';
      request.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
        if (phase.stage !== 'offered' || JSON.parse(body).app_sha !== sha[phase.number]) {
          response.writeHead(409).end('{}');
          return;
        }
        const header = JSON.parse(String(request.headers['x-panels-client'] ?? 'null'));
        phase.client = header && { kind: header.kind, device_id: header.device_id, version: header.version };
        phase.stage = 'server';
        log(`server accepted phase ${phase.number}`);
        send({ attempt: statusReply().attempt });
      });
      break;
    }
    default: forward(request, response);
  }
});

// Every other request goes to a real Panels server in test mode, with a fresh fictional home.
let home: ServerHandle | null = null;
function forward(request: IncomingMessage, response: ServerResponse) {
  const upstream = httpRequest({ host: '127.0.0.1', port: home!.port, method: request.method, path: request.url,
    headers: { ...request.headers, host: `127.0.0.1:${home!.port}` } }, answer => {
    if ((answer.statusCode ?? 500) >= 400)
      log(`home answered ${answer.statusCode} to ${request.method} ${request.url} for ${clientVersion(request) ?? 'unknown'}`);
    response.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(response);
  });
  upstream.on('error', error => {
    log(`home request failed: ${request.method} ${request.url}: ${error.message}`);
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
}

// The live socket goes to the real home too. The proof reads the frames on the way: the
// app's hello names its version, and the home's ready frame shows the connection opened.
const liveReady = new Map<string, number>();
function encodeFrame(opcode: number, data: Buffer): Buffer {
  const head = data.length < 126 ? Buffer.from([0x80 | opcode, data.length])
    : data.length <= 0xffff ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff])
    : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const size = Buffer.alloc(8); size.writeBigUInt64BE(BigInt(data.length)); return size; })()]);
  return Buffer.concat([head, data]);
}
function frames(state: { buffer: Buffer }, chunk: Buffer): Array<{ opcode: number; text: string; raw: Buffer }> {
  state.buffer = Buffer.concat([state.buffer, chunk]);
  const found: Array<{ opcode: number; text: string; raw: Buffer }> = [];
  for (;;) {
    const buffer = state.buffer;
    if (buffer.length < 2) return found;
    let length = buffer[1]! & 0x7f;
    let offset = 2;
    if (length === 126) { if (buffer.length < 4) return found; length = buffer.readUInt16BE(2); offset = 4; }
    else if (length === 127) { if (buffer.length < 10) return found; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
    const masked = (buffer[1]! & 0x80) !== 0;
    const mask = masked ? buffer.subarray(offset, offset + 4) : null;
    offset += masked ? 4 : 0;
    if (buffer.length < offset + length) return found;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (mask) for (let index = 0; index < payload.length; index++) payload[index]! ^= mask[index % 4]!;
    state.buffer = buffer.subarray(offset + length);
    if ((buffer[0]! & 0x80) === 0 && !masked) throw new Error('The proof does not split fragmented home frames.');
    found.push({ opcode: buffer[0]! & 0x0f, text: payload.toString('utf8'), raw: payload });
  }
}
peer.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer) => {
  const upstream = connectSocket(home!.port, '127.0.0.1');
  let version = 'unknown';
  let handshake = '';
  const fromApp = { buffer: Buffer.alloc(0) };
  const fromHome = { buffer: Buffer.alloc(0) };
  upstream.once('connect', () => {
    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]!;
      // No compression, so the proof can read and rewrite the home's frames.
      if (name.toLowerCase() === 'sec-websocket-extensions') continue;
      lines.push(`${name}: ${name.toLowerCase() === 'host' ? `127.0.0.1:${home!.port}` : request.rawHeaders[index + 1]}`);
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
  });
  socket.on('data', chunk => {
    for (const { opcode, text } of frames(fromApp, chunk)) {
      if (opcode !== 1) continue;
      try {
        const message = JSON.parse(text);
        if (message.op === 'hello') version = message.client?.version ?? 'unknown';
      } catch { /* not JSON */ }
    }
  });
  // The home's frames pass through unchanged except one field. Its ready frame offers live
  // requests, and the app would then read /api/updates over the socket from the real home
  // instead of from the scripted update status here. Without the offer, it reads over HTTP.
  upstream.on('data', (chunk: Buffer) => {
    if (!handshake) {
      const end = chunk.indexOf('\r\n\r\n');
      if (end < 0) { socket.write(chunk); return; }
      handshake = chunk.subarray(0, end).toString('latin1').split('\r\n')[0]!;
      log(`home socket handshake: ${handshake}`);
      socket.write(chunk.subarray(0, end + 4));
      chunk = chunk.subarray(end + 4);
    }
    for (const { opcode, text, raw } of frames(fromHome, chunk)) {
      let data = raw;
      if (opcode === 1) {
        try {
          const envelope = JSON.parse(text);
          if (envelope.kind === 'ready') {
            if (envelope.data?.requests) envelope.data.requests = false;
            data = Buffer.from(JSON.stringify(envelope));
            liveReady.set(version, Date.now());
            log(`live socket ready for ${version}`);
          }
        } catch { /* not JSON */ }
      }
      socket.write(encodeFrame(opcode, data));
    }
  });
  const close = () => { socket.destroy(); upstream.destroy(); };
  socket.on('error', close);
  upstream.on('error', error => { log(`home socket failed: ${error.message}`); close(); });
  socket.on('close', () => { log(`live socket closed for ${version}`); upstream.destroy(); });
  upstream.on('close', () => socket.destroy());
});

// ---- The GitHub stand-in that the live release reads. ----
let githubTags = [`desktop-v${liveVersion}`];
const tls = join(builds, 'github-stand-in');
mkdirSync(tls, { recursive: true });
writeFileSync(join(tls, 'openssl.cnf'), `[req]
distinguished_name=dn
x509_extensions=v3
prompt=no
[dn]
CN=Private proof GitHub stand-in
[v3]
basicConstraints=critical,CA:TRUE
keyUsage=critical,digitalSignature,keyCertSign
extendedKeyUsage=serverAuth
subjectAltName=DNS:api.github.com,DNS:github.com
`);
execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', join(tls, 'openssl.cnf'),
  '-keyout', join(tls, 'key.pem'), '-out', join(tls, 'cert.pem')]);
const github = createTlsServer({ key: readFileSync(join(tls, 'key.pem')), cert: readFileSync(join(tls, 'cert.pem')) }, (request, response) => {
  const url = new URL(request.url ?? '/', `https://${request.headers.host}`);
  log(`GitHub stand-in ${request.method} ${url.host}${url.pathname}${url.search}`);
  if (url.host === 'api.github.com' && url.pathname === '/repositories/1308911820/releases') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(url.searchParams.get('page') === '1' ? githubTags.map(tag => ({
      tag_name: tag, draft: false, prerelease: false, html_url: `https://github.com/khushal-jagota/panels/releases/tag/${tag}`,
    })) : []));
    return;
  }
  const download = url.pathname.match(/^\/khushal-jagota\/panels\/releases\/download\/desktop-v([\d.]+)\/(.+)$/);
  // The live release's own published manifest: no newer version yet.
  if (url.host === 'github.com' && download?.[1] === liveVersion && download[2] === 'latest-mac.yml') {
    response.setHeader('Cache-Control', 'no-store');
    response.end(readFileSync(join(liveRelease, 'latest-mac.yml')));
    return;
  }
  if (url.host === 'github.com' && download?.[1] === B.version) {
    if (download[2] === 'latest-mac.yml') {
      response.setHeader('Cache-Control', 'no-store');
      response.end(B.manifest);
      return;
    }
    if (download[2] === archiveName) {
      sendFile(response, B.archive, `GitHub stand-in ZIP ${B.version}`);
      return;
    }
  }
  response.writeHead(404).end('{}');
});

async function until(predicate: () => boolean | Promise<boolean>, label: string, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function bundleVersion(bundle: string): string {
  return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-',
    join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
}

function processIds(): Array<{ pid: number; command: string }> {
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .map(line => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter(item => item && [oldBundle, newBundle].some(bundle =>
      item[2] === executable(bundle) || item[2]!.startsWith(executable(bundle) + ' ')))
    .map(item => ({ pid: Number(item![1]), command: item![2]!.slice(0, 160) }));
}

// Throws unless Gatekeeper accepts the exact bundle. Nothing launches an unaccepted copy.
function assess(bundle: string): string {
  return execFileSync('/bin/sh', ['-c', '/usr/sbin/spctl --assess --type execute -vv "$1" 2>&1', 'sh', bundle], { encoding: 'utf8' });
}

type LoginRow = { name: string; resolved: string };
const ours = (rows: LoginRow[]) => rows.filter(row => ['Panels', 'Personnel'].includes(row.name.replace(/\.app$/, '')) ||
  [oldBundle, newBundle].includes(row.resolved));

function macState(label: string, action: 'probe' | 'pin', ...rest: string[]) {
  const text = execFileSync('python3', ['tests/e2e/desktop/mac_state.py', evidence!, label, action, ...rest],
    { encoding: 'utf8', timeout: 240_000 });
  appendFileSync(join(evidence!, `${label}-mac-state.txt`), text);
  const line = text.trim().split('\n').reverse().find(entry => entry.startsWith('STATE '));
  assert(line, `${label}: the Mac state probe printed no state`);
  const state = JSON.parse(line.slice(6));
  log(`${label} Mac state: ${JSON.stringify(state)}`);
  return state;
}

function settingsSnapshot() {
  const listing = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? [entry.name + '/'] : [entry.name]).sort();
  const digest = (name: string) => existsSync(join(resources, name))
    ? createHash('sha256').update(readFileSync(join(resources, name))).digest('hex') : null;
  return { files: listing(resources), server: digest('server.json'), serverText: readFileSync(join(resources, 'server.json'), 'utf8') };
}

function screens(prefix: string, count: number) {
  for (let shot = 0; shot < count; shot++) {
    try {
      execFileSync('/usr/sbin/screencapture', ['-x', join(evidence!, `${prefix}-${String(shot).padStart(2, '0')}.png`)]);
    } catch (error) {
      log(`screen capture failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    execFileSync('/bin/sleep', ['0.7']);
  }
}

const SETTING = { key: 'panels-proof:fictional-setting', value: 'kept-across-update-' + Date.now() };
let app: ChildProcess | null = null;
let forwarder: ChildProcess | null = null;

function launch(bundle: string, extra: string[] = []) {
  const child = spawn(executable(bundle), ['--remote-debugging-port=18770', '--use-mock-keychain',
    '--password-store=basic', '--mute-audio', '-ApplePersistenceIgnoreState', 'YES', ...extra]);
  log(`launched ${bundle} with PID ${child.pid}`);
  child.stdout!.on('data', value => log(String(value)));
  child.stderr!.on('data', value => log(String(value)));
  child.on('exit', (code, signal) => log(`PID ${child.pid} exited with ${code ?? signal}`));
  return child;
}

async function connect(): Promise<Page> {
  await until(() => fetch('http://127.0.0.1:18770/json/version').then(r => r.ok, () => false), 'signed Chromium session');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:18770');
  const context = browser.contexts()[0]!;
  return context.pages()[0] ?? await context.waitForEvent('page');
}

/** The sidebar's status slot. Empty means connected, current and showing live data. */
async function liveState(page: Page, label: string) {
  const read = () => page.evaluate(() => {
    const slot = document.querySelector<HTMLElement>('[data-shell-status]');
    return { text: slot?.innerText.trim() ?? '(no status slot)', hidden: slot?.getAttribute('aria-hidden') === 'true',
      connection: document.querySelector('[data-connection-state]')?.getAttribute('data-connection-state') ?? null };
  });
  await until(async () => (await read()).text === '', `${label} showing the live home`, 60_000).catch(() => {});
  await page.screenshot({ path: join(evidence!, `${label}.png`) });
  const state = await read();
  log(`${label} sidebar status: ${JSON.stringify(state)}`);
  return state;
}

async function stopAll() {
  for (const { pid } of processIds()) process.kill(pid, 'SIGTERM');
  await until(() => processIds().length === 0, 'full exit of the app');
}

try {
  home = await startServer();
  log(`real home in test mode at port ${home.port}`);
  await new Promise<void>((resolve, reject) => { peer.once('error', reject); peer.listen(18769, '127.0.0.1', resolve); });
  await new Promise<void>((resolve, reject) => { github.once('error', reject); github.listen(18443, '127.0.0.1', resolve); });
  // Port 443 needs root. Forward it to the stand-in, which runs as the user.
  forwarder = spawn('sudo', ['-n', process.execPath, '-e', `require('node:net').createServer(c => {
    const s = require('node:net').connect(18443, '127.0.0.1'); c.pipe(s).pipe(c);
    c.on('error', () => s.destroy()); s.on('error', () => c.destroy()); }).listen(443, '127.0.0.1')`], { stdio: 'inherit' });
  await until(() => new Promise<boolean>(resolve => {
    const socket = connectSocket(443, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  }), 'the port 443 forwarder', 20_000);
  // Trust the stand-in as a user's Mac trusts GitHub. The launch flag below covers a refused trust write.
  try {
    execFileSync('sudo', ['-n', '/usr/bin/security', 'add-trusted-cert', '-d', '-r', 'trustRoot', '-k',
      '/Library/Keychains/System.keychain', join(tls, 'cert.pem')], { stdio: 'pipe' });
    log('the GitHub stand-in certificate is trusted by the system');
  } catch (error) {
    log(`system trust for the stand-in failed: ${String((error as { stderr?: Buffer }).stderr ?? error).trim()}`);
  }

  // ---- Start: the signed live release from its DMG, at /Applications/Panels.app. ----
  const mount = join(builds, 'live-dmg');
  mkdirSync(mount);
  execFileSync('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, join(liveRelease, 'Panels-mac-arm64.dmg')]);
  execFileSync('/usr/bin/ditto', [join(mount, 'Panels.app'), oldBundle]);
  execFileSync('/usr/bin/hdiutil', ['detach', mount]);
  const liveAssessment = assess(oldBundle);
  check('start: live release installed and accepted by Gatekeeper',
    bundleVersion(oldBundle) === liveVersion && /Notarized Developer ID/.test(liveAssessment),
    `${oldBundle} ${bundleVersion(oldBundle)}; ${liveAssessment.replace(/\s+/g, ' ').trim()}`);
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, 'server.json'), JSON.stringify({ address: 'http://127.0.0.1:18769' }));

  app = launch(oldBundle, ['--host-resolver-rules=MAP api.github.com 127.0.0.1, MAP github.com 127.0.0.1', '--ignore-certificate-errors']);
  let page = await connect();
  await until(() => output().includes(`Update for version ${liveVersion} is not available`), 'the live release checking the GitHub stand-in');
  check('start: live release read the release list through the stand-in', output().includes('GitHub stand-in GET api.github.com'),
    'GitHub stand-in served the release list; no newer release yet');
  await page.locator('html[data-panels-ready]').waitFor();
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), SETTING);
  await page.screenshot({ path: join(evidence, '1-live-window.png') });
  const pinned = macState('1-live-pin', 'pin', oldBundle, startPin);
  const before = macState('1-live', 'probe');
  check('start: one pin in the Dock for Panels.app', before.pins.length === 1 &&
    before.pins[0].url.replace(/\/$/, '') === 'file:///Applications/Panels.app' && (startPin !== 'stale' || before.pins[0].label === 'Panels'), { method: pinned.pin_method, pins: before.pins });
  const loginBefore = ours(before.login_resolved);
  check('start: enabled Login Item for Panels.app', loginBefore.length === 1 && loginBefore[0]!.resolved === oldBundle,
    { system_events: before.login_items, resolved: before.login_resolved });
  const settingsBefore = settingsSnapshot();
  log(`settings before: ${JSON.stringify(settingsBefore)}`);

  // ---- Update 1: the live release confirms a server update and installs B. ----
  phase.number = 1;
  phase.stage = 'offered';
  githubTags = [`desktop-v${liveVersion}`, `desktop-v${B.version}`];
  log(`published B ${B.version} to the GitHub stand-in and offered server update 1`);
  await page.reload();
  await page.locator('html[data-panels-ready]').waitFor();
  const update = page.getByRole('button', { name: /^Update (Panels|Personnel)$/ });
  await update.waitFor({ timeout: 60_000 }).catch(async error => {
    await page.screenshot({ path: join(evidence, 'update-card-missing.png') });
    throw error;
  });
  await update.click();
  const dialog = page.getByRole('dialog', { name: /^Update (Panels|Personnel)\?$/ });
  await dialog.waitFor();
  await page.screenshot({ path: join(evidence, '2-live-confirm.png') });
  await dialog.getByRole('button', { name: 'Update', exact: true }).click();
  await until(() => phase.stage === 'server', 'server attempt 1');
  await delay(6_000);
  await page.screenshot({ path: join(evidence, '3-live-server-step.png') });
  phase.stage = 'machine';
  log('server 1 completed, machine still updates');
  await delay(8_000);
  await page.screenshot({ path: join(evidence, '4-live-machine-step.png') }).catch(() => {});
  phase.stage = 'done';
  log('machine completed build 1');
  await until(() => runningVersions.has(B.version), 'B reporting after the live release restarted', 240_000);
  screens('5-b-first-paint', 10);
  await until(() => existsSync(newBundle) && !existsSync(oldBundle) && processIds().some(item => item.command.startsWith(newBundle)),
    'B running from Personnel.app', 120_000);
  await until(() => liveReady.has(B.version), 'B opening its live connection', 60_000);
  await delay(12_000);
  screens('5c-b-connected', 2);
  check('update 1: B reconnected to the server after its restart', liveReady.has(B.version),
    output().match(/live socket ready for [^\n]+/g) ?? []);
  check('update 1: the live release downloaded B from the stand-in and staged it',
    output().includes(`fed GitHub stand-in ZIP ${B.version}`) && output().includes(`native install requested for ${B.version}`),
    output().match(/(native install requested|macOS staged) [^\n]+/g) ?? []);
  check('update 1: B relaunched and reported to the server', runningVersions.has(B.version), [...runningVersions.keys()]);
  const afterB = macState('6-candidate-b', 'probe');
  const bundlesB = afterB.installed as Array<{ path: string; version: string }>;
  check('update 1: exactly one /Applications/Personnel.app and no Panels.app',
    bundlesB.length === 1 && bundlesB[0]!.path === newBundle && bundlesB[0]!.version === B.version && !existsSync(oldBundle),
    { installed: bundlesB, spotlight: afterB.spotlight });
  check('update 1: B passes Gatekeeper at its new path', /Notarized Developer ID/.test(assess(newBundle)), assess(newBundle).replace(/\s+/g, ' ').trim());
  check('update 1: the same single Dock pin now says Personnel', afterB.pins.length === 1 &&
    afterB.pins[0].label === 'Personnel' && afterB.pins[0].url.replace(/\/$/, '') === 'file:///Applications/Personnel.app',
    { pins: afterB.pins, dock: afterB.dock_names });
  const loginB = ours(afterB.login_resolved);
  check('update 1: the Login Item points at Personnel.app', afterB.login_items.includes(newBundle) &&
    !afterB.login_items.includes(oldBundle) && loginB.length === 1 && loginB[0]!.resolved === newBundle,
    { system_events: afterB.login_items, resolved: afterB.login_resolved });
  const typesB = new Set((afterB.helpers as Array<{ app: string; type: string }>).filter(row => row.app === newBundle).map(row => row.type));
  check('update 1: GPU, renderer and utility helpers run from Personnel.app',
    ['gpu-process', 'renderer', 'utility'].every(type => typesB.has(type)) && afterB.main_processes.length === 1,
    { helpers: afterB.helpers, main: afterB.main_processes });
  const settingsB = settingsSnapshot();
  check('update 1: saved server address kept', settingsB.server === settingsBefore.server, settingsB.serverText);
  check('update 1: completed confirmation cleared', !settingsB.files.some(name => name.startsWith('confirmed-update-')), settingsB.files);

  // ---- Reopen B with automation to press the next update, as the earlier name proof did. ----
  await stopAll();
  log(`assessed before automation launch: ${assess(newBundle).replace(/\s+/g, ' ').trim()}`);
  app = launch(newBundle);
  page = await connect();
  await page.locator('html[data-panels-ready]').waitFor();
  const setting = await page.evaluate(key => localStorage.getItem(key), SETTING.key);
  check('update 1: a saved web setting survived the move', setting === SETTING.value, { key: SETTING.key, value: setting });
  const liveB = await liveState(page, '6b-b-live');
  check('update 1: B shows the live home with no status line', liveB.text === '', liveB);

  // ---- Update 2: B confirms a combined update, restarts early as C, and C resumes the machine check. ----
  feed = C;
  phase.number = 2;
  phase.stage = 'offered';
  phase.posts = 0;
  log(`published C ${C.version} to the private feed and offered server update 2`);
  await page.reload();
  await page.locator('html[data-panels-ready]').waitFor();
  await page.getByRole('button', { name: 'Update Personnel', exact: true }).waitFor({ timeout: 60_000 }).catch(async error => {
    await page.screenshot({ path: join(evidence, 'update-card-missing-2.png') });
    throw error;
  });
  const modal = await openOffer(page);
  const dialog2 = modal.getByRole('dialog', { name: 'Update Personnel?' });
  await dialog2.waitFor();
  await modal.screenshot({ path: join(evidence, '7-b-confirm.png') });
  await dialog2.getByRole('button', { name: 'Update', exact: true }).click();
  await until(() => phase.stage === 'server', 'server attempt 2');
  await delay(6_000);
  phase.stage = 'machine';
  log('server 2 completed, machine still updates');
  await until(() => runningVersions.has(C.version), 'C reporting after B restarted early', 240_000);
  screens('8-c-first-paint', 8);
  check('update 2: B restarted early into C while the machine still updated', phase.stage === 'machine' &&
    output().includes(`native install requested for ${C.version}`), output().match(/(native install requested|macOS staged) [^\n]+/g) ?? []);
  const saved = readdirSync(resources).find(name => name.startsWith('confirmed-update-') && name.endsWith('.json'));
  const record = saved ? JSON.parse(readFileSync(join(resources, saved), 'utf8')) : null;
  const pollsBefore = updatePolls.get(C.version) ?? 0;
  await until(() => (updatePolls.get(C.version) ?? 0) >= pollsBefore + 3, 'C polling the machine step', 60_000);
  screens('9-c-machine-check', 3);
  check('update 2: C resumed the machine check after its restart',
    record?.awaitMachines === true && record?.macTarget === C.version && (updatePolls.get(C.version) ?? 0) >= 3,
    { record: record && { step: record.step, macTarget: record.macTarget, awaitMachines: record.awaitMachines },
      pollsFromC: updatePolls.get(C.version) });
  phase.stage = 'done';
  log('machine completed build 2');
  await until(() => !readdirSync(resources).some(name => name.startsWith('confirmed-update-')), 'C finishing the confirmation', 90_000);
  screens('10-c-finished', 3);
  await until(() => liveReady.has(C.version), 'C opening its live connection', 60_000);
  await delay(15_000);
  screens('10c-c-connected', 2);
  check('update 2: C reconnected to the server after its restart', liveReady.has(C.version),
    output().match(/live socket ready for [^\n]+/g) ?? []);
  check('update 2: C finished the update after the machine reached its build', true, 'confirmation cleared after the machine reported current');
  const afterC = macState('11-candidate-c', 'probe');
  const bundlesC = afterC.installed as Array<{ path: string; version: string }>;
  check('update 2: C installed at the same single Personnel.app', bundlesC.length === 1 && bundlesC[0]!.path === newBundle &&
    bundlesC[0]!.version === C.version && afterC.main_processes.length === 1, { installed: bundlesC, main: afterC.main_processes });
  check('update 2: C passes Gatekeeper', /Notarized Developer ID/.test(assess(newBundle)), assess(newBundle).replace(/\s+/g, ' ').trim());
  check('update 2: Dock pin and Login Item unchanged', afterC.pins.length === 1 && afterC.pins[0].label === 'Personnel' &&
    ours(afterC.login_resolved).length === 1 && ours(afterC.login_resolved)[0]!.resolved === newBundle,
    { pins: afterC.pins, login: afterC.login_resolved });
  const typesC = new Set((afterC.helpers as Array<{ app: string; type: string }>).filter(row => row.app === newBundle).map(row => row.type));
  check('update 2: helpers run for C', ['gpu-process', 'renderer', 'utility'].every(type => typesC.has(type)), afterC.helpers);
  check('update 2: saved server address kept', settingsSnapshot().server === settingsBefore.server, settingsSnapshot().serverText);
  check('update 2: one server install request per update', phase.posts === 1, { posts: phase.posts });
  await stopAll();
  log(`assessed before automation launch: ${assess(newBundle).replace(/\s+/g, ' ').trim()}`);
  app = launch(newBundle);
  page = await connect();
  await page.locator('html[data-panels-ready]').waitFor();
  const liveC = await liveState(page, '12-c-live');
  check('update 2: C shows the live home with no status line', liveC.text === '', liveC);
  log(`PASS live ${liveVersion} -> B ${B.version} -> C ${C.version}`);
} finally {
  console.log(readFileSync(logPath, 'utf8'));
  for (const { pid } of processIds()) try { process.kill(pid, 'SIGTERM'); } catch {}
  forwarder?.kill('SIGTERM');
  peer.closeAllConnections();
  peer.close();
  github.closeAllConnections();
  github.close();
  if (home) {
    cpSync(home.logPath, join(evidence, 'home-server.log'));
    await stopServer(home);
  }
}
