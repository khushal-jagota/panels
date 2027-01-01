/** Installs an app on the machine it runs on, so run it only on a disposable hosted Mac. */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkDismissals, draft, openOffer } from './update_confirmation.ts';
import { checkIPhoneDraft, seedIPhoneDraft } from './iphone_draft.ts';
import { checkUnsentWork, forward, forwardLiveConnection, leaveUnsentWork, startChatWithPage, waitForHomeScreens } from './unsent_work.ts';
import { chromium } from '@playwright/test';

const [builds, evidence, scenario] = process.argv.slice(2);
if (process.platform !== 'darwin' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  !builds || !evidence || !['move', 'move-empty-folder', 'move-locked', 'combined', 'mac-only', 'failed-signature', 'quit', 'late', 'quit-late', 'disconnect', 'iphone'].includes(scenario ?? ''))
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
// An app from before the new ID. The package under its ID brings it to A, and then A updates to C.
const move = scenario === 'move' || scenario === 'move-empty-folder' || scenario === 'move-locked';
const oldExecutable = join(bundle, 'Contents', 'MacOS', 'Panels');
const rightsCheck = fileURLToPath(new URL('../../../desktop/scripts/check_app_rights.sh', import.meta.url));

function release(build: 'old' | 'a' | 'a/old-app' | 'b' | 'c', archiveName = 'Regular-Staff-arm64.zip') {
  const dir = join(builds!, `regular-staff-mac-proof-${build}`);
  const manifest = readFileSync(join(dir, 'latest-mac.yml'), 'utf8');
  const version = manifest.match(/^version:\s*(\S+)/m)?.[1];
  assert(version, 'The signed artifact must have a version.');
  const bridge = Number(manifest.match(/^bridgeVersion:\s*(\d+)/m)?.[1]);
  return { manifest, archive: join(dir, archiveName), version, bridge };
}

const releases = { a: release('a'), b: release('b'), c: release('c') };
log(`A=${releases.a.version} B=${releases.b.version} C=${releases.c.version}`);
let badRelease: typeof releases.c | undefined;
if (scenario === 'failed-signature') {
  const badFolder = join(builds, 'invalid-c');
  execFileSync('/usr/bin/ditto', ['-x', '-k', releases.c.archive, badFolder]);
  appendFileSync(join(badFolder, productName + '.app', 'Contents', 'Resources', 'app.asar'), 'invalid signature proof');
  const archive = join(builds, 'bad-c.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(badFolder, productName + '.app'), archive]);
  const digest = createHash('sha512');
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  const sha512 = digest.digest('base64');
  const manifest = releases.c.manifest.replace(/sha512: .+/g, `sha512: ${sha512}`)
    .replace(/size: \d+/g, `size: ${statSync(archive).size}`);
  badRelease = { ...releases.c, archive, manifest };
}

let feed = move ? release('a/old-app', 'Panels-mac-arm64.zip') : combined || iphone ? releases.a : releases.b;
let stage: 'offered' | 'server' | 'machine' | 'done' = 'offered';
let posts = 0;
let heldChecks: Array<() => void> | null = null;
let offline = false;
let missedPolls = 0;
const runningVersions = new Set<string>();
const machine = { machine_id: 'proof-machine', name: 'Proof machine', changed: true, target_build_id: 'proof-build' };
const receipt = { attempt_id: 'private-proof-attempt', from_sha: from, to_sha: to, deadline_at: null, interruption: null,
  ...(iphone ? { confirmation: {
    client: { kind: 'ios', device_id: 'proof-iphone', version: 'proof' }, mac: true,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    machines: [{ machine_id: machine.machine_id, target_build_id: machine.target_build_id }], minimum_bridge_version: 3,
  } } : {}) };
// Only `move` has a real home, for the work that a person has not sent. The other runs do not install its packages.
const fixture = scenario === 'move' ? await import('../support/server.ts') : null;
const home = await fixture?.startServer({ host: 'test_host' });
const peer = createServer((request, response) => {
  const send = (value: object) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  };
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (path === '/api/meta') {
    const identity = JSON.parse(String(request.headers['x-panels-client'] ?? '{}'));
    if (identity.version && !runningVersions.has(identity.version)) {
      runningVersions.add(identity.version);
      log(`running Mac reported ${identity.version}`);
    }
  }
  if (home && !['/latest-mac.yml', `/${basename(feed.archive)}`].includes(path)) {
    forward(home, request, response);
    return;
  }
  switch (path) {
    case '/latest-mac.yml':
      if (scenario === 'combined') response.once('finish', () => log('Mac feed reply sent.'));
      response.setHeader('Cache-Control', 'no-store');
      response.end(feed.manifest);
      break;
    case `/${basename(feed.archive)}`:
      const sentVersion = feed.version;
      response.once('finish', () => log(`fed ZIP for ${sentVersion}`));
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': statSync(feed.archive).size });
      createReadStream(feed.archive).pipe(response);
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
        screens: combined || iphone ? { sha256: 'f'.repeat(64) } : undefined,
        compatibility: { desktop_shell: { minimum_bridge_version: 3 } } });
      break;
    }
    case '/api/updates': {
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

try {
  await new Promise<void>((resolve, reject) => {
    peer.once('error', reject);
    peer.listen(18769, '127.0.0.1', resolve);
  });
  const first = move ? release('old', 'Panels-mac-arm64.zip') : releases.a;
  const extracted = join(builds, 'initial');
  execFileSync('/usr/bin/ditto', ['-x', '-k', first.archive, extracted]);
  execFileSync('/bin/mv', [join(extracted, move ? 'Panels.app' : productName + '.app'), bundle]);
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
  assert.equal(installedVersion(), first.version);
  if (scenario === 'move') {
    // Only its owner can open the last public app with the old ID. The update must repair that.
    execFileSync('/bin/chmod', ['-R', 'go-rwx', bundle]);
    assert.notEqual(spawnSync(rightsCheck, [bundle]).status, 0, 'The old app must start with closed rights.');
  }
  if (scenario === 'move-locked') {
    // This account cannot write to Applications. The updater then asks for the right to add a system service.
    // Allow only that right, so nobody types a password there. The package that moves the app asks for another one.
    const root = (...args: string[]) => execFileSync('/usr/bin/sudo', args, { stdio: 'ignore' });
    root('/usr/sbin/chown', '-R', 'root:wheel', bundle);
    root('/bin/chmod', '-R', 'go-w', bundle);
    root('/usr/sbin/chown', 'root:wheel', dirname(bundle));
    root('/bin/chmod', '755', dirname(bundle));
    root('/usr/bin/security', 'authorizationdb', 'write', 'com.apple.ServiceManagement.daemons.modify', 'allow');
  }
  const firstData = move ? join(support, 'Panels') : resources;
  mkdirSync(firstData, { recursive: true });
  writeFileSync(join(firstData, 'server.json'), JSON.stringify({ address: 'http://127.0.0.1:18769' }));
  if (move) writeFileSync(join(firstData, 'window.json'), JSON.stringify({
    bounds: { x: 44, y: 52, width: 930, height: 610 }, maximized: false,
  }));
  // Electron can make this folder before the app moves its files there.
  if (scenario === 'move-empty-folder') mkdirSync(resources);
  if (scenario === 'combined') {
    writeFileSync(join(resources, 'window.json'), JSON.stringify({
      bounds: { x: 40, y: 60, width: 1000, height: 700 }, maximized: true,
    }));
  }
  function launch(program = executable) {
    // The move uses the real Keychain, because macOS ties an entry to the app ID that made it.
    const child = spawn(program, ['--remote-debugging-port=18770',
      ...(move ? [] : ['--use-mock-keychain', '--password-store=basic']), '--mute-audio', '-ApplePersistenceIgnoreState', 'YES']);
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
    return context.pages()[0] ?? await context.waitForEvent('page');
  }
  let app = launch(move ? oldExecutable : executable);
  let outputStart = 0;
  const output = () => readFileSync(logPath, 'utf8').slice(outputStart);
  const assertStillA = () => {
    assert.deepEqual(processIds(), [app.pid]);
    assert.equal(installedVersion(), releases.a.version);
    assert(!output().includes('native install requested'));
  };
  let page = await connect();
  let ticket: string | undefined;
  if (home) await waitForHomeScreens(page, home);
  if (move) {
    const script = (text: string) => execFileSync('/usr/bin/osascript', ['-e', text], { encoding: 'utf8', timeout: 30_000 }).trim();
    const screenshot = (name: string) => execFileSync('/usr/sbin/screencapture', ['-x', join(evidence!, name + '.png')]);
    // Only the exit status counts. The command prints no key, and its output is thrown away.
    const checkKeychain = (when: string) => {
      const found = ['Regular Staff', 'Panels', 'Chromium', 'Electron'].filter(name =>
        spawnSync('/usr/bin/security', ['find-generic-password', '-s', `${name} Safe Storage`], { stdio: 'ignore' }).status === 0);
      log(`Keychain entries ${when}: ${found.join(', ') || 'none'}`);
      assert.deepEqual(found, [], 'The new app ID brings up a Keychain question for an entry of the old ID.');
    };
    script(`tell application "System Events" to make login item at end with properties {path:"${bundle}", hidden:false}`);
    const place = () => page.evaluate(() => [screenX, screenY, outerWidth, outerHeight]);
    const firstPlace = await place();
    log(`window before: ${firstPlace.join(' ')}; new folder: ${existsSync(resources) ? readdirSync(resources).join(', ') || 'empty' : 'none'}`);
    await page.evaluate(() => localStorage.setItem('proof-unsent-text', 'Kept from the earlier address'));
    await until(() => output().includes(`verified ${feed.version}`), 'the old app accepting the package under its ID', 150_000);
    await page.reload();
    await page.getByRole('button', { name: updateButton, exact: true }).waitFor({ timeout: 30_000 });
    if (home) {
      ticket = await startChatWithPage(home);
      await leaveUnsentWork(page, ticket);
      await page.screenshot({ path: join(evidence, 'unsent-before.png') });
      log('Unsent words, an unsent picture and a half-filled form are in the old app.');
    }
    checkKeychain('after the old app was used');
    if (home) {
      // The home now needs C. Only the package under the old ID can bring the old app to A, and A is still too old.
      assert(releases.c.bridge > releases.a.bridge, 'The home must need a newer app than A.');
      home.environment.REGULAR_STAFF_TEST_DESKTOP_BRIDGE = String(releases.c.bridge);
      await fixture!.restartServer(home);
      log(`The home now needs an app with ${releases.c.bridge}. A has ${releases.a.bridge}.`);
      const restartButton = (then = '') => {
        try {
          return script(`tell application "System Events" to tell (first process whose unix id is ${app.pid})
            repeat with shown in (get windows)
              if exists button "Restart Regular Staff" of shown then
                ${then}
                return "found"
              end if
            end repeat
          end tell`) === 'found';
        } catch (error) {
          // The app can close while it answers.
          log(`The window of the old app did not answer: ${String((error as { stderr?: string }).stderr ?? error).trim()}`);
          return false;
        }
      };
      await until(() => restartButton(), 'the question of the old app to restart', 60_000);
      let open = true;
      for (let press = 1; open && press <= 3; press++) {
        // The window fades in. A press before it is complete can get lost.
        await delay(2_000);
        screenshot(`old-app-asks-${press}`);
        log(`press ${press} on Restart Regular Staff`);
        restartButton('click button "Restart Regular Staff" of shown');
        for (let look = 0; open && look < 10; look++) {
          await delay(500);
          open = processIds().includes(app.pid!) && restartButton();
        }
        log(`after press ${press} the question is ${open ? 'still open' : 'gone'}`);
      }
      if (open) {
        screenshot('old-app-still-asks');
        log(`in front: ${script('tell application "System Events" to get {name, unix id} of first process whose frontmost is true')}`);
        throw new Error('No press on Restart Regular Staff reached the old app.');
      }
    } else {
      const dialog = (await openOffer(page, evidence, log)).getByRole('dialog', { name: 'Update Regular Staff?' });
      await dialog.getByRole('button', { name: 'Update', exact: true }).click();
    }
    if (scenario === 'move-locked') {
      const enclosed = join(bundle, 'Contents', 'Helpers', productName + '.app', 'Contents', 'MacOS', productName);
      const programs = () => execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n');
      const asks = () => programs().some(line => line === oldExecutable || line.startsWith(oldExecutable + ' '));
      await until(() => existsSync(enclosed) && asks(), 'the package that moves the app, opened by the updater', 150_000);
      await delay(6_000);
      assert(asks(), 'The package must wait for the password.');
      screenshot('password-question');
      // Nobody clicks. The text is invented, and Escape reaches the question only if it has the keyboard.
      script('tell application "System Events" to keystroke "invented"');
      await delay(2_000);
      screenshot('password-typed');
      script('tell application "System Events" to key code 53');
      await until(() => !asks() && programs().some(line => line.startsWith(enclosed)), 'the app from inside the package after Escape', 20_000);
      await until(() => runningVersions.has(releases.a.version), 'the new app at its server');
      await delay(10_000);
      assert(!asks(), 'macOS must not ask again by itself.');
      screenshot('password-refused');
      log('PASS the password question has the keyboard directly after the update, and Escape opens the new app');
      console.log(readFileSync(logPath, 'utf8'));
      process.exit(0);
    }
    await until(() => runningVersions.has(releases.a.version), 'the app with the new ID', 150_000);
    await delay(5_000);
    screenshot('moved');
    checkKeychain('after the first start under the new ID');
    const moved = processIds();
    assert.equal(moved.length, 1);
    if (home) {
      assert.equal(script(`tell application "System Events" to tell (first process whose unix id is ${moved[0]})
        repeat with shown in (get windows)
          if exists button "Later" of shown then return "question"
        end repeat
        return "none"
      end tell`), 'none', 'No native question may stand in front of the page.');
    }
    assert.match(execFileSync('/bin/ps', ['-p', String(moved[0]), '-o', 'command='], { encoding: 'utf8' }), /MacOS\/Regular Staff/);
    assert.equal(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist')],
      { encoding: 'utf8' }).trim(), 'com.regularstaff.desktop');
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
    assert.deepEqual(readdirSync(dirname(bundle)).filter(name => name.includes('Regular Staff')), [basename(bundle)]);
    checkRights();
    assert(existsSync(join(resources, 'server.json')) && !existsSync(firstData), 'The data folder must move.');
    assert.equal(script('tell application "System Events" to get path of every login item'), bundle);
    log(`permissions before: ${execFileSync('/usr/bin/defaults', ['read', 'com.regularstaff.desktop', 'PermissionsBeforeMove'], { encoding: 'utf8' })}`);
    process.kill(moved[0]!, 'SIGTERM');
    await until(() => processIds().length === 0, 'full exit of the moved app');
    const closedAt = Date.now();
    // A hosted Mac never allowed notifications. Show the question that a person gets who did.
    execFileSync('/usr/bin/defaults', ['write', 'com.regularstaff.desktop', 'PermissionsBeforeMove', '-dict', 'notifications', 'changed']);
    if (!home) feed = releases.b;
    outputStart = statSync(logPath).size;
    log(`next start ${Date.now() - closedAt} ms after the close`);
    app = launch();
    page = await connect();
    const pages = () => page.context().pages().map((other, number) => `${number}${other === page ? ' (held by the test)' : ''} ${other.url()}`).join(', ') || 'none';
    log(`pages before the wait: ${pages()}`);
    const newerApp = page.locator('[data-newer-app]');
    await page.waitForURL('regularstaff://app/**')
      .then(() => home && newerApp.getByRole('heading', { name: 'One more update' }).waitFor({ timeout: 30_000 })).catch(async error => {
        screenshot('one-more-update-missing');
        log(`pages after the wait: ${pages()}`);
        log(`running: ${processIds().join(', ') || 'none'}; app ended with ${app.exitCode ?? app.signalCode ?? 'nothing'}`);
        const crashes = join(homedir(), 'Library', 'Logs', 'DiagnosticReports');
        log(`crash reports: ${existsSync(crashes) ? readdirSync(crashes).join(', ') || 'none' : 'none'}`);
        const shows = page.evaluate(() => JSON.stringify({
          address: location.href, visibility: document.visibilityState, document: document.readyState,
          marks: { ...document.documentElement.dataset }, page: document.querySelector('[data-newer-app]')?.outerHTML.slice(0, 500),
          dialogs: [...document.querySelectorAll('dialog[open]')].map(dialog => dialog.className),
          text: document.body.innerText.slice(0, 2_000),
        }));
        log(`page shows: ${await Promise.race([shows, delay(5_000, 'no answer in 5 seconds')]).catch(String)}`);
        await page.screenshot({ path: join(evidence, 'one-more-update-missing-page.png'), timeout: 5_000 })
          .catch(failure => log(`no picture of the page: ${failure}`));
        throw error;
      });
    log(`pages after the wait: ${pages()}`);
    assert.equal(await page.evaluate(() => localStorage.getItem('proof-unsent-text')), 'Kept from the earlier address');
    assert.deepEqual(await place(), firstPlace);
    log(`window after: ${firstPlace.join(' ')}`);
    await delay(6_000);
    screenshot('notifications-reason');
    script(`tell application "System Events" to click button "Continue" of sheet 1 of window 1 of (first process whose unix id is ${app.pid})`);
    await delay(5_000);
    screenshot('notifications-macos');
    const asked = spawnSync('/usr/bin/defaults', ['read', 'com.apple.ncprefs', 'apps'], { encoding: 'utf8' });
    log(`macOS keeps notification settings for the new ID: ${asked.stdout.includes('com.regularstaff.desktop')}`);
    checkKeychain('at the end');
    log('The app moved to the new ID with its data and its login item.');
    if (home) {
      await page.screenshot({ path: join(evidence, 'between-the-updates.png') });
      const opened: string[] = [];
      page.context().on('page', other => opened.push(other.url()));
      feed = releases.c;
      await newerApp.getByRole('button', { name: 'Update', exact: true }).click();
      await newerApp.getByRole('button', { name: 'Updating…' }).waitFor({ timeout: 5_000 });
      screenshot('between-the-updates-pressed');
      await until(() => runningVersions.has(releases.c.version), 'C after one press', 150_000);
      assert.deepEqual(opened, [], 'One press on the page must be enough.');
    }
  }
  async function reopen() {
    const original = app.pid;
    assert(app.kill('SIGTERM'));
    await until(() => processIds().length === 0, 'full exit of A');
    assert.equal(installedVersion(), releases.a.version);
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
    await page.locator('html[data-panels-ready]').waitFor();
    await seedIPhoneDraft(page);
    await checkIPhoneDraft(page, 'before restart');
    log('Exact iPhone draft verified before restart.');
    assertStillA();
    feed = releases.c;
    stage = 'server';
    log(`the iPhone confirmed ${to} and ${feed.version} is published`);
    await delay(35_000);
    assert(page.url().startsWith('regularstaff://app/'), 'The Mac app must wait for the server and machine.');
    assertStillA();
    stage = 'machine';
    log('server completed, machine still updates');
    await delay(20_000);
    assert(page.url().startsWith('regularstaff://app/'), 'The Mac app must wait for the selected machine.');
    stage = 'done';
    log('machine completed selected build');
    await until(() => page.url().startsWith('regularstaff://update/'), 'the Mac app taking the confirmation', 60_000);
    await page.screenshot({ path: join(evidence, 'iphone-adopted.png') });
  } else if (combined) {
    await until(() => output().includes(`Update for version ${releases.a.version} is not available`), 'startup check with no update');
  } else if (!home) {
    await until(() => output().includes(`verified ${releases.b.version}`), 'verified B');
  }
  if (!iphone && !home) {
    assertStillA();
    if (!late) feed = badRelease ?? releases.c;
    log(`offered ${feed.version} while A remained open`);
    await page.reload();
    if (combined) {
      await page.locator('html[data-panels-ready]').waitFor();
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
  if (iphone || home) {
    // The native installer controls the relaunch arguments. Reopen verified C with the debugging port.
    process.kill(relaunch[0]!, 'SIGTERM');
    await until(() => processIds().length === 0, 'full exit of C');
    launch();
    page = await connect();
    await page.waitForURL('regularstaff://app/**');
    if (home) {
      await waitForHomeScreens(page, home);
      await checkUnsentWork(page, ticket!);
      assert.equal(await page.locator('[data-newer-app]').count(), 0);
      await page.screenshot({ path: join(evidence, 'unsent-after.png') });
      log('The words, the picture and the form are in C, and C works with the home.');
    } else {
      await checkIPhoneDraft(page, 'after restart');
      log('Exact iPhone draft verified after restart in C.');
    }
  }
  log(`PASS installed ${installedVersion()} and relaunched once from PID ${app.pid} to ${relaunch[0]}`);
} finally {
  console.log(readFileSync(logPath, 'utf8'));
  for (const pid of processIds()) process.kill(pid, 'SIGTERM');
  peer.close();
  peer.closeAllConnections();
  if (home) await fixture!.stopServer(home);
}
