/** Installs an app on the machine it runs on, so run it only on a disposable hosted Mac. */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDismissals, draft, openOffer } from './update_confirmation.ts';
import { checkIPhoneDraft, seedIPhoneDraft } from './iphone_draft.ts';
import { checkUnsentWork, forward, forwardLiveConnection, leaveUnsentWork, startChatWithPage, waitForHomeScreens } from './unsent_work.ts';
import { published, signature } from './public_release.ts';
import { chromium } from '@playwright/test';

const [builds, evidence, scenario] = process.argv.slice(2);
if (process.platform !== 'darwin' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  !builds || !evidence || !['public', 'between', 'by-hand', 'combined', 'mac-only', 'failed-signature', 'quit', 'late', 'quit-late', 'disconnect', 'iphone'].includes(scenario ?? ''))
  throw new Error('Run the signed proof only on the disposable hosted Mac.');

const { productName } = JSON.parse(readFileSync(new URL('../../../desktop/package.json', import.meta.url), 'utf8'));
const bundle = join('/Applications', productName + '.app');
const executable = join(bundle, 'Contents', 'MacOS', productName);
const support = join(homedir(), 'Library', 'Application Support');
const resources = join(support, 'Regular Staff');
assert(!existsSync(bundle) && !existsSync(resources), 'The proof requires its own app and updater state.');
mkdirSync(evidence, { recursive: true });
const logPath = join(evidence, 'proof.log');
const log = (text: string) => appendFileSync(logPath, `${new Date().toISOString()} ${text.trimEnd()}\n`);
const from = 'a'.repeat(40);
const to = 'c'.repeat(40);
const lostReply = scenario === 'quit-late' || scenario === 'disconnect';
const quit = scenario === 'quit' || lostReply;
const late = scenario === 'late' || lostReply;
const combined = scenario === 'combined' || quit || late;
const iphone = scenario === 'iphone';
// The person has 0.0.11466 and updates to A, or has 0.0.11442 and puts A in its place by hand.
const live = scenario === 'public' ? await published(process.env.PUBLIC_TARGET!, builds, log) : null;
const automatic = !!live || scenario === 'between';
const earlier = automatic || scenario === 'by-hand';
const old = live?.rehearsal || scenario === 'by-hand';
const firstData = old ? join(support, 'Panels') : resources;
if (live) assert(!existsSync(firstData), 'The published app needs a fresh data folder.');
const oldExecutable = join(bundle, 'Contents', 'MacOS', 'Panels');
const rightsCheck = fileURLToPath(new URL('../../../desktop/scripts/check_app_rights.sh', import.meta.url));

function release(build: 'old' | 'between' | 'a' | 'b' | 'c', archiveName = 'Regular-Staff-arm64.zip') {
  const dir = join(builds!, `regular-staff-mac-proof-${build}`);
  const manifest = readFileSync(join(dir, 'latest-mac.yml'), 'utf8');
  const version = manifest.match(/^version:\s*(\S+)/m)?.[1];
  assert(version, 'The signed artifact must have a version.');
  const bridge = Number(manifest.match(/^bridgeVersion:\s*(\d+)/m)?.[1]);
  return { manifest, archive: join(dir, archiveName), version, bridge };
}

// Public runs never serve a package. Only the expected offer version is known here.
const releases = live ? null : { a: release('a'), b: release('b'), c: release('c') };
if (releases) log(`A=${releases.a.version} B=${releases.b.version} C=${releases.c.version}`);
let badRelease: ReturnType<typeof release> | undefined;
if (releases && scenario === 'failed-signature') {
  const badFolder = join(builds, 'invalid-c');
  execFileSync('/usr/bin/ditto', ['-x', '-k', releases.c.archive, badFolder]);
  appendFileSync(join(badFolder, productName + '.app', 'Contents', 'Resources', 'app.asar'), 'invalid signature proof');
  // The feed serves a package only under the name that the release list gives.
  const archive = join(builds, 'damaged-c', basename(releases.c.archive));
  mkdirSync(dirname(archive));
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(badFolder, productName + '.app'), archive]);
  const digest = createHash('sha512');
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  const sha512 = digest.digest('base64');
  const manifest = releases.c.manifest.replace(/sha512: .+/g, `sha512: ${sha512}`)
    .replace(/size: \d+/g, `size: ${statSync(archive).size}`);
  badRelease = { ...releases.c, archive, manifest };
}

// The app looks for an update at its start, and then only after six hours.
let feed = !releases ? null : scenario === 'by-hand' ? release('between') : scenario === 'between' || combined || iphone ? releases.a : releases.b;
let stage: 'offered' | 'server' | 'machine' | 'done' = 'offered';
let posts = 0;
let heldChecks: Array<() => void> | null = null;
let offline = false;
let missedPolls = 0;
let updateReads = 0;
const servedArchives = new Set<string>();
const runningVersions = new Set<string>();
const machine = { machine_id: 'proof-machine', name: 'Proof machine', changed: true, target_build_id: 'proof-build' };
const receipt = { attempt_id: 'private-proof-attempt', from_sha: from, to_sha: to, deadline_at: null, interruption: null,
  ...(iphone ? { confirmation: {
    client: { kind: 'ios', device_id: 'proof-iphone', version: 'proof' }, mac: true,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    machines: [{ machine_id: machine.machine_id, target_build_id: machine.target_build_id }], minimum_bridge_version: 3,
  } } : {}) };
// The work that a person has not sent needs a real home. It is the public home of the same day as 0.0.11466.
const fixture = earlier ? await import(pathToFileURL(join(process.env.REGULAR_STAFF_PUBLIC_HOME!, 'tests/e2e/support/server.ts')).href) as
  typeof import('../support/server.ts') : null;
const home = await fixture?.startServer({ host: 'test_host' });
const peer = createServer((request, response) => {
  const send = (value: object) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  };
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (path === '/api/meta') {
    const identity = JSON.parse(String(request.headers['x-regular-staff-client'] ?? request.headers['x-panels-client'] ?? '{}'));
    if (identity.kind === 'desktop' && identity.version && !runningVersions.has(identity.version)) {
      runningVersions.add(identity.version);
      log(`running Mac reported ${identity.version}`);
    }
  }
  if (home && (!feed || !['/latest-mac.yml', `/${basename(feed.archive)}`].includes(path))) {
    forward(home, request, response);
    return;
  }
  assert(feed);
  switch (path) {
    case '/latest-mac.yml':
      if (scenario === 'combined') response.once('finish', () => log('Mac feed reply sent.'));
      response.setHeader('Cache-Control', 'no-store');
      response.end(feed.manifest);
      break;
    case `/${basename(feed.archive)}`:
      const { archive, version: sentVersion } = feed;
      response.once('finish', () => {
        servedArchives.add(archive);
        log(`fed ZIP for ${sentVersion}`);
      });
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': statSync(archive).size });
      createReadStream(archive).pipe(response);
      break;
    case '/api/resource-body': {
      const key = new URL(request.url!, 'http://127.0.0.1').searchParams.get('key');
      const body = key === '/api/avatars' ? { chief: { avatar: { character: 'wizard', eyes: 'round' }, colour: 'colour-gold' }, managers: [] }
        : key === '/api/review/queue' ? { available: true, installation_id: 'proof', scope: 'proof', entries: [],
          counts: { new_entries: 0, skipped_entries: 0, new_cards: 0, skipped_cards: 0 } } : null;
      if (body) send({ key, epoch: 'proof', revision: '1', body });
      else response.writeHead(404).end('{}');
      break;
    }
    case '/api/meta': {
      send({ app_sha: stage === 'done' || stage === 'machine' ? to : from,
        ios_home_compatibility_level: 3,
        screens: combined || iphone ? { sha256: 'f'.repeat(64) } : undefined,
        compatibility: { desktop_shell: { minimum_bridge_version: 3 } } });
      break;
    }
    case '/api/updates': {
      updateReads++;
      if (scenario === 'combined') response.once('finish', () => log('Server update reply sent.'));
      if (offline) {
        missedPolls++;
        response.writeHead(503).end();
        break;
      }
      const offered = combined && stage === 'offered';
      const agents = offered ? ['Build the report', 'Design Manager', 'Planning conversation'] : [];
      const finished = stage === 'machine' || stage === 'done';
      const reply = () => send({
        app_sha: finished ? to : from,
        state: offered ? 'available' : stage === 'server' ? 'updating' : 'up_to_date',
        allowed_actions: offered ? ['update'] : [], available: offered ? { app_sha: to } : null,
        attempt: stage === 'offered' ? null : { ...receipt, state: finished ? 'done' : 'installing' },
        machines: finished ? [{ ...machine, attempt_id: receipt.attempt_id, state: stage === 'done' ? 'current' : 'updating',
          build_id: stage === 'done' ? machine.target_build_id : 'old' }] : [],
        available_machines: offered ? [{ ...machine, state: 'available' }] : [],
        writes_admitted: stage !== 'server', interruption: { stops_agents: offered, agents },
        detail: offered ? agents.join(', ') : null,
        card: offered ? { title: 'Update available', tone: 'settled', warnings: ['Check this device'], machines: [],
          action: { label: 'Update', does: 'install' } } : undefined,
      });
      if (heldChecks) heldChecks.push(reply);
      else reply();
      break;
    }
    case '/api/updates/install': {
      posts++;
      log(`server received install request ${posts}`);
      let body = '';
      request.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
        if (!combined || stage !== 'offered' || JSON.parse(body).app_sha !== to) {
          response.writeHead(409).end('{}');
          return;
        }
        log('server accepted selected release');
        stage = 'server';
        if (lostReply) {
          offline = true;
          if (scenario === 'disconnect') response.destroy();
          else {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.write('{"attempt":');
          }
        } else send({ attempt: { ...receipt, state: 'installing' } });
      });
      break;
    }
    default: response.writeHead(404).end('{}');
  }
});

if (home) forwardLiveConnection(home, peer);
// Without screens from its home, the app shows a page of its own with a shorter name on the button.
const updateButton = combined || home ? 'Update Regular Staff' : 'Update';

async function until(predicate: () => boolean | Promise<boolean>, label: string, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function installedVersion(): string {
  return execFileSync('/usr/bin/plutil', [
    '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist'),
  ], { encoding: 'utf8' }).trim();
}

function checkRights(): void {
  log(execFileSync(rightsCheck, [bundle], { encoding: 'utf8' }));
}

function processIds(): number[] {
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .map(line => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter(item => item && [executable, oldExecutable].some(path => item[2] === path || item[2]?.startsWith(path + ' ')))
    .map(item => Number(item![1]));
}

const monitorPath = join(evidence, 'windows.log');
const monitor = live ? spawn(join(process.env.RUNNER_TEMP!, 'watch-mac')) : null;
monitor?.stdout.on('data', data => appendFileSync(monitorPath, data));
const windows = () => readFileSync(monitorPath, 'utf8');
const captureScreen = (when: string) => execFileSync('/usr/sbin/screencapture', ['-x', join(evidence, when + '.png')]);
proof: try {
  if (monitor) await until(() => existsSync(monitorPath) && windows().includes('ready'), 'Mac window observer');
  await new Promise<void>((resolve, reject) => {
    peer.once('error', reject);
    peer.listen(18769, '127.0.0.1', resolve);
  });
  const first = live?.first ?? (scenario === 'by-hand' ? release('old', 'Panels-mac-arm64.zip') : scenario === 'between' ? release('between') : releases!.a);
  const target = live ? process.env.PUBLIC_TARGET! : releases!.a.version;
  const extracted = join(builds, 'initial');
  execFileSync('/usr/bin/ditto', ['-x', '-k', first.archive, extracted]);
  execFileSync('/bin/mv', [join(extracted, old ? 'Panels.app' : productName + '.app'), bundle]);
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
  assert.equal(installedVersion(), first.version);
  if (live) {
    log(`Installed starting version ${installedVersion()} at ${bundle}`);
    signature(bundle, log, old);
  }
  mkdirSync(firstData, { recursive: true });
  writeFileSync(join(firstData, 'server.json'), JSON.stringify({ address: 'http://127.0.0.1:18769' }));
  if (earlier) writeFileSync(join(firstData, 'window.json'), JSON.stringify({
    bounds: { x: 44, y: 52, width: 930, height: 610 }, maximized: false,
  }));
  if (scenario === 'combined') {
    writeFileSync(join(resources, 'window.json'), JSON.stringify({
      bounds: { x: 40, y: 60, width: 1000, height: 700 }, maximized: true,
    }));
  }
  function launch(program = executable) {
    // These runs use the real Keychain, because macOS ties an entry to the app ID that made it.
    const child = spawn(program, ['--remote-debugging-port=18770',
      ...(earlier ? [] : ['--use-mock-keychain', '--password-store=basic']), '--mute-audio', '-ApplePersistenceIgnoreState', 'YES']);
    log(`launched ${installedVersion()} with PID ${child.pid}`);
    child.stdout.on('data', value => log(String(value)));
    child.stderr.on('data', value => log(String(value)));
    child.on('exit', (code, signal) => log(`PID ${child.pid} exited with ${code ?? signal}`));
    return child;
  }
  async function connect() {
    await until(() => fetch('http://127.0.0.1:18770/json/version').then(r => r.ok, () => false), 'signed Chromium session');
    // Playwright's default focus emulation lets a hidden update view paint on macOS.
    const browser = await chromium.connectOverCDP('http://127.0.0.1:18770', { noDefaults: scenario === 'combined' });
    const context = browser.contexts()[0]!;
    // The first start after an install by hand opens hidden pages that move the saved data.
    const shown = () => context.pages().find(page => /^(regularstaff|panels):/.test(page.url()) && !page.url().includes('/saved-data-move'));
    await until(() => !!shown(), 'the window of the app');
    return shown()!;
  }
  let app = launch(old ? oldExecutable : executable);
  let outputStart = 0;
  const output = () => readFileSync(logPath, 'utf8').slice(outputStart);
  let page = await connect();
  if (earlier) {
    await waitForHomeScreens(page, home!);
    // Only the exit status counts. The command prints no key, and its output is thrown away.
    const checkKeychain = (when: string) => {
      const found = ['Regular Staff', 'Panels', 'Chromium', 'Electron'].filter(name => {
        const { status } = spawnSync('/usr/bin/security', ['find-generic-password', '-s', `${name} Safe Storage`], { stdio: 'ignore' });
        // 44 means that there is no such entry. Another status means that the search itself failed.
        assert([0, 44].includes(status!), `The Keychain search ended with ${status}.`);
        return status === 0;
      });
      log(`Keychain entries ${when}: ${found.join(', ') || 'none'}`);
      assert.deepEqual(found, [], 'An entry of the earlier app brings up a Keychain question.');
    };
    const place = () => page.evaluate(() => [screenX, screenY, outerWidth, outerHeight]);
    const firstPlace = await place();
    if (live) log(`Starting window bounds: ${firstPlace.join(', ')}`);
    let offeredHash: string | undefined;
    if (automatic) {
      await until(() => output().includes(`verified ${target}`), 'verified ' + target, 180_000);
      offeredHash = live?.checkOffer(firstData);
      await page.reload();
      await page.getByRole('button', { name: updateButton, exact: true }).waitFor({ timeout: 30_000 });
    }
    const ticket = await startChatWithPage(home!);
    await leaveUnsentWork(page, ticket);
    await page.evaluate(() => localStorage.setItem('panels.appearance', 'dark'));
    await page.screenshot({ path: join(evidence, 'unsent-before.png') });
    log(`Unsent words, an unsent picture and a half-filled form are in ${first.version}.`);
    checkKeychain('before');
    const close = async (pid: number) => {
      process.kill(pid, 'SIGTERM');
      await until(() => processIds().length === 0, 'full exit');
    };
    if (automatic) {
      // 0.0.11466 saves what the person allowed before. The question about the microphone can come months later.
      if (!live) execFileSync('/usr/bin/defaults', ['write', 'com.regularstaff.desktop', 'PermissionsBeforeMove', '-dict', 'microphone', '-bool', 'YES']);
      const dialog = (await openOffer(page, evidence, log)).getByRole('dialog', { name: 'Update Regular Staff?' });
      if (live) {
        await dialog.waitFor();
        captureScreen('offer');
      }
      await dialog.getByRole('button', { name: 'Update', exact: true }).click();
      await until(() => runningVersions.has(target), 'a relaunch as ' + target, 150_000);
      await delay(5_000);
      assert.equal(processIds().length, 1);
      if (live) {
        captureScreen('automatic-relaunch');
        const pid = processIds()[0]!;
        assert.notEqual(pid, app.pid);
        const launches = windows().split('\n').filter(line => line.startsWith('launch ') && line.endsWith('/Regular Staff') && !line.startsWith(`launch ${app.pid} `));
        log(`Automatic relaunch from ${app.pid} to ${pid}: ${launches.join(', ')}`);
        assert.deepEqual(launches, [`launch ${pid} ${executable}`]);
        assert.deepEqual([...runningVersions], [first.version, target]);
      }
      // The native installer controls the relaunch arguments. Open again with the debugging port.
      await close(processIds()[0]!);
    } else {
      await close(app.pid!);
      // What Finder does when the person drags the new app over the old one and chooses Replace.
      execFileSync('/bin/rm', ['-r', bundle]);
      execFileSync('/usr/bin/ditto', ['-x', '-k', releases!.a.archive, dirname(bundle)]);
    }
    assert.equal(installedVersion(), target);
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
    if (live) {
      assert.equal(signature(bundle, log), offeredHash);
      log(`Installed ${target}. Opening again for inspection after the automatic relaunch.`);
    }
    checkRights();
    app = launch();
    page = await connect();
    await page.waitForURL('regularstaff://app/**');
    await waitForHomeScreens(page, home!);
    await checkUnsentWork(page, ticket);
    assert.equal(await page.evaluate(() => localStorage.getItem('panels.appearance')), 'dark');
    const finalPlace = await place();
    if (live) log(`Final window bounds: ${finalPlace.join(', ')}`);
    assert.deepEqual(finalPlace, firstPlace);
    assert(!existsSync(join(support, 'Panels')), 'The old data folder must be gone.');
    assert.deepEqual(readdirSync(dirname(bundle)).filter(name => /Regular Staff|Panels/.test(name)), [basename(bundle)]);
    if (scenario === 'between') assert.match(
      execFileSync('/usr/bin/defaults', ['read', 'com.regularstaff.desktop', 'PermissionsBeforeMove'], { encoding: 'utf8' }), /microphone = 1/);
    checkKeychain('after');
    await page.screenshot({ path: join(evidence, 'unsent-after.png') });
    if (live) {
      captureScreen('inspection');
      assert.equal(monitor!.exitCode, null);
      assert.doesNotMatch(windows(), /^prompt /m);
    }
    log(`PASS ${scenario}: the words, the picture, the form, the settings and the window place are in ${target}, and there is one app.`);
    await close(app.pid!);
    break proof;
  }
  assert(releases && feed);
  const assertStillA = () => {
    assert.deepEqual(processIds(), [app.pid]);
    assert.equal(installedVersion(), target);
    assert(!output().includes('native install requested'));
  };
  async function reopen() {
    const original = app.pid;
    assert(app.kill('SIGTERM'));
    await until(() => processIds().length === 0, 'full exit of A');
    assert.equal(installedVersion(), target);
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
    const file = readdirSync(resources).find(name => name.startsWith('confirmed-update-') && name.endsWith('.json'));
    assert(file, 'A full quit must leave the confirmation on disk.');
    const saved = JSON.parse(readFileSync(join(resources, file), 'utf8'));
    log(`after exit: ${JSON.stringify(saved)}`);
    assert.equal(saved.step, offline ? 'server' : 'machines');
    assert.equal(saved.failure, null);
    assert.equal(saved.server.receipt, offline ? null : receipt.attempt_id);
    assert.equal(posts, 1);
    const polls = missedPolls;
    app = launch();
    assert.notEqual(app.pid, original);
    page = await connect();
    if (offline) {
      await until(() => missedPolls > polls, 'recovery during the outage');
      await page.locator('[data-update-cover][open]').waitFor();
      await page.screenshot({ path: join(evidence, 'offline.png') });
      const restored = await page.evaluate(() =>
        (window as unknown as { regularStaff: { desktopUpdate(action: 'status'): Promise<unknown> } }).regularStaff.desktopUpdate('status'));
      log(`offline view: ${JSON.stringify(restored)}`);
      const { startedAt: _started, ...shown } = restored as { startedAt?: number };
      assert.deepEqual(shown, { phase: 'running', status: null, step: 'server', serverAnswers: false });
      await page.getByText('Waiting for the server', { exact: true }).waitFor();
      offline = false;
    }
    log(`reopened A after full exit of PID ${original}, new PID ${app.pid}`);
    assertStillA();
  }
  if (combined || iphone) {
    await page.routeWebSocket('**/api/live', socket => {
      socket.onMessage(message => {
        if (JSON.parse(String(message)).op === 'hello')
          socket.send(JSON.stringify({ kind: 'ready', sub: null, seq: 1, data: { heartbeat_ms: 60_000 } }));
      });
    });
  }
  if (iphone) {
    await until(() => output().includes(`Update for version ${releases.a.version} is not available`), 'startup check with no update');
    await page.reload();
    await page.locator('html[data-regular-staff-ready]').waitFor();
    await seedIPhoneDraft(page);
    await checkIPhoneDraft(page, 'before restart');
    log('Exact iPhone draft verified before restart.');
    assertStillA();
    feed = releases.c;
    stage = 'server';
    log(`the iPhone confirmed ${to} and ${feed.version} is published`);
    let reads = updateReads;
    await delay(35_000);
    assert(updateReads > reads, 'The app must read the state of the server while it waits.');
    assert(page.url().startsWith('regularstaff://app/'), 'The Mac app must wait for the server and machine.');
    assertStillA();
    stage = 'machine';
    log('server completed, machine still updates');
    reads = updateReads;
    await delay(20_000);
    assert(updateReads > reads, 'The app must read the state of the machine while it waits.');
    assert(page.url().startsWith('regularstaff://app/'), 'The Mac app must wait for the selected machine.');
    stage = 'done';
    log('machine completed selected build');
    await until(() => page.url().startsWith('regularstaff://update/'), 'the Mac app taking the confirmation', 60_000);
    await page.screenshot({ path: join(evidence, 'iphone-adopted.png') });
  } else if (combined) {
    await until(() => output().includes(`Update for version ${releases.a.version} is not available`), 'startup check with no update');
  } else {
    await until(() => output().includes(`verified ${releases.b.version}`), 'verified B');
  }
  if (!iphone) {
    assertStillA();
    if (!late) feed = badRelease ?? releases.c;
    log(`offered ${feed.version} while A remained open`);
    await page.reload();
    if (combined) {
      await page.locator('html[data-regular-staff-ready]').waitFor();
      const cachedOffer = await page.evaluate(() =>
        (window as unknown as { regularStaff: { macUpdateAvailable(): Promise<boolean> } }).regularStaff.macUpdateAvailable());
      assert.equal(cachedOffer, false);
    }
    if (scenario === 'combined') await page.evaluate(() => { location.hash = '#/review'; });
    const update = page.getByRole('button', { name: updateButton, exact: true });
    await update.waitFor({ timeout: 30_000 }).catch(async error => {
      await page.screenshot({ path: join(evidence, 'update-card-missing.png') });
      log(`sidebar status: ${await page.locator('[data-shell-status]').evaluateAll(nodes =>
        nodes.map(node => `${node.getAttribute('aria-hidden') ?? ''}|${(node as HTMLElement).innerText}`).join(' / '))}`);
      throw error;
    });
    const workspace = page;
    if (scenario === 'combined') {
      await workspace.waitForFunction(() => outerWidth >= screen.availWidth && outerHeight >= screen.availHeight);
      log('Maximized workspace, no focus emulation.');
      await checkDismissals(workspace, evidence, slow => {
        if (slow) heldChecks = [];
        else {
          assert(heldChecks?.length, 'The update check must still be in flight.');
          heldChecks.forEach(reply => reply());
          heldChecks = null;
        }
      }, () => {
        assertStillA();
        assert.equal(posts, 0);
      }, log);
      log('Slow checks, Cancel, Escape, stalled opening and failed draft protection kept the workspace and draft.');
    }
    page = await openOffer(workspace, evidence, log);
    const dialog = page.getByRole('dialog', { name: 'Update Regular Staff?' });
    await dialog.waitFor();
    if (combined) assert.equal(await page.locator('img.backdrop').count(), 1, 'the confirm must stand over the pressed screen');
    // Older homes can send work titles in detail as well as in the list of agents.
    assert.equal((await dialog.innerText()).replace(/\s+/g, ' ').trim(),
      combined ? 'Update Regular Staff? You have 3 agents working. Cancel Update' : 'Update Regular Staff? Cancel Update');
    await page.screenshot({ path: join(evidence, 'confirmation.png') });
    await dialog.getByRole('button', { name: 'Update', exact: true }).click();
    if (combined) {
      await until(() => stage === 'server', 'server attempt');
      if (scenario === 'combined') {
        const saved = await workspace.evaluate(() => new Promise<{ entries: [string, string][] }[]>((resolve, reject) => {
          const db = indexedDB.open('panels-update-restart');
          db.onsuccess = () => {
            const copies = db.result.transaction('copies').objectStore('copies').getAll();
            db.result.close();
            copies.onsuccess = () => resolve(copies.result);
            copies.onerror = () => reject(copies.error);
          };
        }));
        assert(saved.some(copy => copy.entries.some(([key, text]) =>
          key === 'panels.pending-draft:owner:chief' && JSON.parse(text).words === draft)), 'The confirmed update must keep the draft across restart.');
      }
      assertStillA();
      const line = page.locator('[data-update-cover] .now');
      await line.waitFor();
      const said = await line.innerText();
      log(`step line: ${said.replace(/\s+/g, ' ')}`);
      assert.match(said, /\d+:\d\d/);
      await page.screenshot({ path: join(evidence, 'step-line.png') });
      if (scenario === 'disconnect') {
        await until(() => missedPolls > 0 || posts > 1, 'read-only recovery after a lost reply');
        assert.equal(posts, 1, 'the dropped socket must not replay the accepted POST');
      }
      if (lostReply) await reopen();
      stage = 'machine';
      log('server completed, machine still updates');
      await page.getByText('Updating machines', { exact: true }).waitFor();
      if (scenario === 'quit') {
        execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
        const duplicate = spawn(executable, ['--use-mock-keychain', '--password-store=basic', '--mute-audio']);
        await until(() => duplicate.exitCode !== null || duplicate.signalCode !== null, 'second process exit');
        assert.equal(duplicate.exitCode, 0);
        assertStillA();
        log('second process exited cleanly while the original kept the machine step');
        await reopen();
      } else await page.reload();
      await page.getByText('Updating machines', { exact: true }).waitFor();
      await page.screenshot({ path: join(evidence, 'machine-progress.png') });
      assertStillA();
      if (late) {
        feed = releases.c;
        log(`offered ${feed.version} after confirmation while the machine was still updating`);
      }
      stage = 'done';
      log('machine completed selected build');
    } else if (badRelease) {
      await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 120_000 });
      assertStillA();
      assert(servedArchives.has(badRelease.archive), 'The app must get the damaged package.');
      assert.match(output(), /The Mac package did not pass verification[^]*Command failed: \/usr\/bin\/codesign --verify/);
      log(`invalid signature kept ${installedVersion()} running and installed`);
      await page.screenshot({ path: join(evidence, 'failed-verification.png') });
      feed = releases.c;
      await page.getByRole('button', { name: 'Try again' }).click();
    }
  }

  await until(() => runningVersions.has(releases.c.version), 'an actual relaunch as C', 150_000);
  for (let shot = 0; shot < 16; shot++) {
    try {
      execFileSync('/usr/sbin/screencapture', ['-x', join(evidence, `relaunch-${String(shot).padStart(2, '0')}.png`)]);
    } catch (error) {
      log(`screen capture failed: ${error instanceof Error ? error.message : String(error)}`);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  assert.equal(installedVersion(), releases.c.version);
  assert(!readdirSync(resources).some(name => name.startsWith('confirmed-update-') && name.endsWith('.json')),
    'The installed app must clear the completed confirmation.');
  assert(!runningVersions.has(releases.b.version));
  const relaunch = processIds();
  assert.equal(relaunch.length, 1);
  assert.notEqual(relaunch[0], app.pid);
  assert.equal(posts, combined ? 1 : 0);
  log(`server install requests: ${posts}`);
  assert.deepEqual(output().match(/native install requested for [^\n]+/g),
    [`native install requested for ${releases.c.version}`]);
  assert.deepEqual(output().match(/macOS staged [^\n]+/g), [`macOS staged ${releases.c.version}`]);
  checkRights();
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
  if (iphone) {
    // The native installer controls the relaunch arguments. Reopen verified C with the debugging port.
    process.kill(relaunch[0]!, 'SIGTERM');
    await until(() => processIds().length === 0, 'full exit of C');
    launch();
    page = await connect();
    await page.waitForURL('regularstaff://app/**');
    await checkIPhoneDraft(page, 'after restart');
    log('Exact iPhone draft verified after restart in C.');
  }
  log(`PASS installed ${installedVersion()} and relaunched once from PID ${app.pid} to ${relaunch[0]}`);
} finally {
  monitor?.kill();
  if (live) spawnSync('/usr/sbin/screencapture', ['-x', join(evidence, 'end.png')]);
  for (const pid of processIds()) process.kill(pid, 'SIGTERM');
  peer.close();
  peer.closeAllConnections();
  if (home) await fixture!.stopServer(home);
  if (live) {
    await until(() => processIds().length === 0, 'app cleanup');
    const paths = [...new Set([bundle, join(process.env.RUNNER_TEMP!, 'proof-builds'), resources, firstData])];
    execFileSync('/bin/rm', ['-rf', ...paths]);
    assert(!paths.some(path => existsSync(path)));
    log('Test home stopped, no running app, test install, downloads and data removed.');
  }
  console.log(readFileSync(logPath, 'utf8'));
}
