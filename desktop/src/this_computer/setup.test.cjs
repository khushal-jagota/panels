// Setup of this Mac, end to end but for the real release: fictional GitHub answers, a small ZIP
// with a stand-in installer, and a folder of the test. What is left in an existing folder is the
// person's, so setup must not touch it unless the installer's own mark says otherwise.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');

// These fixtures describe a Mac even on the Linux test runner.
Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
const { ThisMacQuestion } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/question.js'));
const { canJoinHome, removeSetupLeftovers, ThisMacSetup } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/setup.js'));
const MARK = 'installation-unfinished.json';

/** The installer stand-in records its request and answers as the test asks. */
const INSTALLER = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const request = JSON.parse(readFileSync(0, 'utf8'));
const folder = process.env.TEST_SETUP_FOLDER;
// A setting from the shell of the person would reach the new home.
const settings = Object.keys(process.env).filter((name) => /^(PLAN|PANELS|REGULAR_STAFF)_/.test(name));
if (settings.length) throw new Error('Settings from outside: ' + settings);
writeFileSync(folder + '/folder-names-installer', String(existsSync('installer-' + process.pid)));
writeFileSync(folder + '/request.json', JSON.stringify(request));
console.log('Unpacking.\\nStarting Regular Staff.\\nA step of a newer home.\\nGetting ready for agents.');
if (existsSync(folder + '/staff-taken')) console.log('Regular Staff cannot add staff at this path, so use panels instead.');
const refusal = readFileSync(folder + '/refusal', 'utf8');
if (refusal) { console.error('Home setup refused: ' + refusal); process.exitCode = 1; }
else console.log('Installed Regular Staff at ' + request.root + '.\\nNext steps: see ops/mac-home/installation.md, After the install.');
`;

function fixture(t, system = 'darwin') {
  const folder = realpathSync(mkdtempSync(join(os.tmpdir(), 'this-mac-')));
  const payload = join(folder, 'payload');
  mkdirSync(join(payload, 'node/bin'), { recursive: true });
  mkdirSync(join(payload, 'server/installation'), { recursive: true });
  writeFileSync(join(payload, 'node/bin/node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
  chmodSync(join(payload, 'node/bin/node'), 0o755);
  writeFileSync(join(payload, 'server/package.json'), '{"type":"module"}');
  writeFileSync(join(payload, 'server/installation/home_main.ts'), INSTALLER);
  mkdirSync(join(payload, 'server/environments/mac_executor'), { recursive: true });
  writeFileSync(join(payload, 'server/environments/mac_executor/join_main.ts'), INSTALLER.replace('Home setup refused', 'Join refused'));
  writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ app_sha: 'a'.repeat(40), runtime_contract: { version: 2, system, architecture: 'arm64', role: 'home' } }));
  writeFileSync(join(payload, 'mac-runtime.json'), JSON.stringify({ application_revision: 'a'.repeat(40), platform: 'darwin', architecture: 'arm64' }));
  const archive = join(folder, 'home.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', payload, '.']);
  const zip = join(folder, 'mac-home.zip');
  execFileSync('python3', ['-c', 'import sys, zipfile; zipfile.ZipFile(sys.argv[1], "w").write(sys.argv[2], "home.tar.gz")', zip, archive]);
  writeFileSync(join(folder, 'refusal'), '');

  const root = join(folder, 'PanelsHome');
  const changed = {
    REGULAR_STAFF_THIS_MAC_TEST_ROOT: root, REGULAR_STAFF_THIS_MAC_TEST_SERVICE: 'com.panels.test.setup',
    TEST_SETUP_FOLDER: folder, SHELL: '',
    PLAN_PORT: '1', PANELS_SERVER_URL: 'http://wrong.example', REGULAR_STAFF_DB_PATH: join(folder, 'wrong/planner.db'),
  };
  const before = Object.fromEntries(Object.keys(changed).map((name) => [name, process.env[name]]));
  Object.assign(process.env, changed);
  t.mock.method(os, 'release', () => '24.0.0');
  t.after(() => {
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(folder, { recursive: true, force: true });
  });

  const sha = 'a'.repeat(40);
  const workflow = '.github/workflows/publish-typescript-release.yml';
  const release = {
    html_url: `https://github.com/regularstaff/regular-staff/releases/tag/server-${sha}-123-1`,
    tag_name: `server-${sha}-123-1`, target_commitish: sha, draft: false, prerelease: false,
    published_at: '2026-01-01T00:00:00Z',
    assets: [{ id: 7, name: 'publication.json' }, { id: 42, name: 'mac-home.zip', size: readFileSync(zip).length }, { id: 43, name: 'app.zip' }, { id: 44, name: 'mac.zip' }],
  };
  const publication = {
    source_run: {
      repository: 'regularstaff/regular-staff', event: 'push', ref: 'refs/heads/main', workflow_path: workflow,
      workflow_ref: `regularstaff/regular-staff/${workflow}@refs/heads/main`, source_sha: sha, run_id: '123', run_attempt: '1',
    },
    publication_run_id: 123, artifact_source: 'github-release', artifact_id: 43, archive_sha256: 'c'.repeat(64),
    manifest: { app_sha: sha }, expires_at: null,
    mac_home: {
      artifact_source: 'github-release', artifact_id: 42,
      archive_sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
      manifest: { app_sha: sha, runtime_contract: { system: 'darwin', architecture: 'arm64', version: 2, role: 'home' } },
    },
  };
  publication.mac = { artifact_source: 'github-release', artifact_id: 44, archive_sha256: publication.mac_home.archive_sha256 };
  const requested = [];
  const fixed = 'https://github.com/regularstaff/regular-staff/releases/download/';
  const fixedAnswers = {};
  const moved = fixed.replace('regularstaff/regular-staff', 'example-owner/example-app');
  const assets = 'https://release-assets.githubusercontent.com/github-production-release-asset/1308911820/';
  const redirects = {};
  const redirect = location => new Response(null, { status: 302, headers: { location } });
  let answer = null;
  const views = [];
  let store = 'https://store.example/mac-home.zip';
  /** What answers at each address of this Mac. */
  const servers = {};
  /** A test can change the address. */
  const place = {};
  const setup = new ThisMacSetup({
    localAddress: () => place.address ?? 'http://127.0.0.1:45678',
    answers: async (address) => servers[address] === 'here',
    moved: async (address) => servers[address]?.problem ? servers[address] : null,
    fetch: async (url, init) => {
      requested.push(url);
      if (answer) return typeof answer === 'function' ? answer() : answer;
      if (url.startsWith(fixed)) return fixedAnswers[url.slice(fixed.length)] ? redirect(url.replace(fixed, moved)) : new Response('', { status: 404 });
      if (url.startsWith(moved)) return redirect(redirects[url.slice(moved.length)] ?? url.replace(moved, assets));
      if (url.startsWith(assets)) return fixedAnswers[url.slice(assets.length)](init);
      if (url.includes('releases?')) return Response.json([release]);
      if (url.endsWith('assets/7')) return Response.json(publication);
      if (url.endsWith('assets/42') || url.endsWith('assets/44')) return new Response(null, { status: 302, headers: { location: store } });
      assert.equal(url, 'https://store.example/mac-home.zip');
      return new Response(readFileSync(zip));
    },
    changed: (view) => views.push(view),
  });
  return {
    root, setup, sha, servers, place, folder, views,
    requests: () => requested.length,
    requested,
    /** What GitHub gives at the fixed addresses, by the path after `releases/download/`. */
    fixedAnswers, redirects, assets,
    publication,
    zip: () => new Response(readFileSync(zip)),
    githubAnswers: (response) => { answer = response; },
    storeAt: (address) => { store = address; },
    refuse: (text) => writeFileSync(join(folder, 'refusal'), text),
    installed: () => existsSync(join(folder, 'request.json')) ? JSON.parse(readFileSync(join(folder, 'request.json'), 'utf8')) : null,
  };
}

test('setup hands the checked release to its installer, and shows what the installer refuses', async (t) => {
  // A correct publication cannot make an archive from another system safe to run.
  const wrong = fixture(t, 'linux');
  assert.match((await wrong.setup.start()).problem, /not for this Mac/);
  assert.equal(wrong.installed(), null);
  const mac = fixture(t);
  assert.deepEqual(await mac.setup.start(), {
    ...mac.setup.view(), phase: 'done', address: 'http://127.0.0.1:45678', detail: 'Starting Regular Staff.', problem: null,
  });
  // The lines after "Starting" are unknown and late, so the step stays.
  assert.deepEqual([...new Set(mac.views.map(({ detail }) => detail))], [null, 'Unpacking.', 'Starting Regular Staff.']);
  assert.equal(mac.views.at(-1).detail, 'Starting Regular Staff.');
  const request = mac.installed();
  assert.equal(request.root, mac.root);
  assert.equal(request.revision, mac.sha);
  assert.equal(request.port, 45678);
  assert(!request.remove_unfinished, 'a first setup asks for no removal');
  mac.refuse('Port 45678 is busy or unavailable.');
  const refused = await mac.setup.start();
  assert.equal(refused.phase, 'failed');
  assert.equal(refused.problem, 'Port 45678 is busy or unavailable.');
  mac.githubAnswers(new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
  assert.match((await mac.setup.start()).problem, /Try again in an hour/);
  mac.githubAnswers(new Response('', { status: 403 }));
  assert.match((await mac.setup.start()).problem, /\(403\)/);
  // An installed app can download a newer runtime. Only a legacy join takes a host Node.
  const { linux } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/linux.js'));
  const payload = join(mac.folder, 'payload');
  const bundled = join(payload, 'node/bin/node');
  const fs = require('node:fs');
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === '/proc/cpuinfo' ? 'flags : avx2' : readFileSync(file, ...args));
  t.mock.method(fs, 'realpathSync', path => path === '/usr/local/bin/node' ? '/opt/node22' : realpathSync(path));
  t.mock.method(require('node:child_process'), 'execFileSync', command => {
    if (command === '/usr/bin/getconf') return 'glibc 2.40';
    if (command === '/sbin/ldconfig') return '';
    assert.equal(command, '/opt/node22');
    return 'v22.18.0';
  });
  writeFileSync(join(payload, 'mac-runtime.json'), JSON.stringify({
    application_revision: mac.sha, schema_version: 1, platform: 'linux', architecture: 'x86_64', role: 'executor',
  }));
  for (const major of [26, 22]) {
    const contract = { version: 2, system: 'linux', architecture: 'x86_64', node_major: major,
      minimum_node_version: major === 22 ? '22.18.0' : '26.0.0', cpu_features: ['avx2'], external_libraries: [], external_executables: [] };
    writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ app_sha: mac.sha, runtime_contract: contract }));
    assert.equal(linux.runtime(payload, mac.sha, false), bundled);
    if (major === 22) rmSync(bundled);
    const node = linux.runtime(payload, mac.sha, true);
    assert.equal(node, major === 22 ? '/opt/node22' : bundled);
    const options = linux.joinOptions({ node, payload });
    if (major === 22) assert.equal(options.node_executable, node);
    else assert(!('node_executable' in options));
  }
});

test('setup offers to remove only a folder with the mark of an unfinished setup, and only after a new press', async (t) => {
  const mac = fixture(t);
  mkdirSync(mac.root);
  writeFileSync(join(mac.root, 'work'), 'kept');
  // A home from before the mark, and one with a link in place of the mark.
  const refusals = [() => {}, () => symlinkSync(join(mac.root, 'work'), join(mac.root, MARK))];
  for (const change of refusals) {
    change();
    for (let press = 0; press < 2; press++) {
      const view = await mac.setup.start();
      assert.equal(view.phase, 'failed');
      assert.equal(view.problem, 'Regular Staff is already installed on this Mac, but it does not answer.');
    }
  }
  assert.equal(mac.requests(), 0, 'nothing is downloaded');
  assert.equal(readFileSync(join(mac.root, 'work'), 'utf8'), 'kept');

  rmSync(join(mac.root, MARK));
  writeFileSync(join(mac.root, MARK), '{}');
  const offer = await mac.setup.start();
  assert.equal(offer.phase, 'failed');
  assert.equal(offer.problem, 'The last setup did not finish. Try again to remove what it left and start again.');
  assert.equal(mac.requests(), 0, 'the first press only says so');
  const work = `The unfinished setup holds work, so the app did not remove it: ${mac.root}`;
  mac.refuse(work);
  assert.equal((await mac.setup.start()).problem, work);
  assert.equal(mac.installed().remove_unfinished, true, 'the installer decides and removes');
  // The offer was for that press only.
  assert.equal((await mac.setup.start()).problem, offer.problem);

  // The app was closed while its installer went on: there is nothing to remove yet.
  writeFileSync(join(mac.root, MARK), JSON.stringify({ installer_pid: process.pid }));
  const before = mac.requests();
  for (let press = 0; press < 2; press++)
    assert.equal((await mac.setup.start()).problem, 'The last setup is still running. Wait for it to finish, then try again.');
  assert.equal(mac.requests(), before);
  assert.deepEqual(readdirSync(mac.root).sort(), [MARK, 'work'].sort(), 'the app itself removes nothing');

  // The server moved away and back, and a person deleted the first folder.
  rmSync(mac.root, { recursive: true });
  for (const name of ['-2', '-10', '-old']) {
    mkdirSync(join(mac.root + name, 'data'), { recursive: true });
    writeFileSync(join(mac.root + name, 'data/planner.db'), '');
  }
  mkdirSync(`${mac.root}-11`); // Not a server.
  assert.equal((await mac.setup.start()).problem,
    'This Mac already has a Regular Staff server in another folder, but it does not answer. Setup does not install a second one next to it.');
  assert.equal(mac.requests(), before);

  // The power went before the mark, and the Finder added its own file.
  const empty = fixture(t);
  mkdirSync(empty.root);
  writeFileSync(join(empty.root, '.DS_Store'), '');
  assert.equal((await empty.setup.start()).problem, offer.problem);
  await empty.setup.start();
  assert.equal(empty.installed().remove_unfinished, true);
});

// Risk: after a server move, setup said that the server does not answer, and never looked at the
// folder and port where a server that came back runs.
test('setup opens the server that is active in any folder, or offers the address of the one that moved', async (t) => {
  const mac = fixture(t);
  t.mock.method(os, 'homedir', () => mac.folder);
  const agents = join(mac.folder, 'Library/LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const install = (suffix, port) => {
    const data = join(`${mac.root}${suffix}`, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'planner.db'), '');
    writeFileSync(join(agents, `com.panels.test.setup${suffix}.plist`), `<dict><key>EnvironmentVariables</key><dict>
      <key>PLAN_DB_PATH</key><string>${data}/planner.db</string><key>PLAN_PORT</key>
      <string>${port}</string></dict></dict>`);
  };
  install('', 45678);
  install('-2', 45679);
  install('-10', 45680);
  const moved = { problem: 'This Regular Staff moved to https://new.example.', movedTo: 'https://new.example' };
  const first = 'http://127.0.0.1:45678';
  const start = async () => { const { phase, address, problem, moved: left } = await mac.setup.start(); return { phase, address, problem, moved: left }; };

  mac.servers[first] = moved;
  mac.servers['http://127.0.0.1:45680'] = 'here';
  assert.deepEqual(await start(), { phase: 'found', address: 'http://127.0.0.1:45680', problem: null, moved: undefined });
  mac.servers['http://127.0.0.1:45680'] = moved;
  assert.deepEqual(await start(), { phase: 'found', address: 'https://new.example', problem: null, moved: true });
  // Moved to A, back into -10, then to B. A is off now, and the newer folder still names B.
  mac.servers[first] = { problem: 'It moved to A, but A does not answer.' };
  assert.deepEqual(await start(), { phase: 'found', address: 'https://new.example', problem: null, moved: true });
  mac.servers['http://127.0.0.1:45680'] = undefined;
  mac.servers[first] = { problem: 'It moved, but it does not answer there.' };
  assert.deepEqual(await start(), { phase: 'failed', address: null, problem: 'It moved, but it does not answer there.', moved: undefined });
  assert.equal(mac.requests(), 0, 'setup installs nothing next to a server that moved');
  assert(existsSync(join(mac.root, 'data/planner.db')));

  // A home that moves to its new folder is off, and only this app can say why.
  const { continueHomeMove, homeMoveHere } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/home_move.js'));
  const account = join(mac.folder, 'moving');
  assert.equal(homeMoveHere(account), null);
  const list = join(account, 'Library/Application Support/RegularStaff-2.move');
  const report = join(list, 'report.txt');
  mkdirSync(list, { recursive: true });
  const record = (result) => writeFileSync(join(list, 'move.json'), JSON.stringify({ result }));
  const began = Date.parse('2026-12-01T12:00:00.000Z');
  record(null);
  writeFileSync(report, '2026-11-01T12:00:00.000Z  Regular Staff moves from A to B.\n2026-11-01T12:01:00.000Z  Regular Staff works at its new place.\n2026-12-01T12:00:00.000Z  Regular Staff goes back to its old place.\n2026-12-01T12:20:00.000Z  Regular Staff goes back to its old place.\n');
  assert.deepEqual(homeMoveHere(account, began + 60_000), { state: 'moves' });
  assert.deepEqual(homeMoveHere(account, began + 11 * 60_000), { state: 'stopped', report });
  // The button of the app starts the move again. A move that runs must not be ended by it.
  const asked = [];
  await continueHomeMove(account, async (file, args) => {
    asked.push([file, ...args].join(' '));
    if (args[0] === 'kickstart') throw new Error('Could not find service');
  });
  const domain = `gui/${process.getuid()}`;
  assert.deepEqual(asked, [`/bin/launchctl kickstart ${domain}/com.regularstaff.home-move`,
    `/bin/launchctl bootstrap ${domain} ${account}/Library/LaunchAgents/com.regularstaff.home-move.plist`]);
  record('moved');
  assert.equal(homeMoveHere(account, began + 60_000), null);

  // The Linux install command leaves the unit when the home is off.
  const { linux } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/linux.js'));
  const current = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/system.js'));
  const units = join(mac.folder, '.config/systemd/user');
  mkdirSync(units, { recursive: true });
  const service = 'com.panels.test.setup.service';
  writeFileSync(join(units, service), `Environment="PLAN_DB_PATH=${mac.root}/data/planner.db"\nEnvironment="PLAN_PORT=48123"\n`);
  const original = current.system;
  current.system = { ...linux, check() {} };
  t.after(() => { current.system = original; });
  mac.servers[first] = undefined;
  assert.match((await start()).problem, /off on this computer.*install command.*Terminal/);
  assert.equal(mac.setup.view().homeOff, true);
  mac.servers['http://127.0.0.1:48123'] = 'here';
  assert.equal((await start()).address, 'http://127.0.0.1:48123');
  delete process.env.REGULAR_STAFF_THIS_MAC_TEST_ROOT;
  delete process.env.REGULAR_STAFF_THIS_MAC_TEST_SERVICE;
  for (const system of [linux, require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD,'this_computer/mac.js')).mac]) {
    const isMac = system !== linux;
    const directory = join(mac.folder,isMac ? 'Library/Application Support' : '.local/share');
    const root = join(directory,isMac ? 'RegularStaff' : 'regular-staff-home');
    const old = join(directory,isMac ? 'PanelsHome' : 'panels-home');
    current.system = { ...system, root: old, check() {}, supported: () => true };
    mkdirSync(join(root,'data'),{recursive:true});
    writeFileSync(join(root,'data/planner.db'),'');
    writeFileSync(isMac ? join(agents,'com.regularstaff.home.plist') : join(units,'com.regularstaff.home.service'),
      isMac ? '<key>PLAN_DB_PATH</key><string>'+root+'/data/planner.db</string><key>PLAN_PORT</key><string>48123</string>'
        : 'Environment="PLAN_DB_PATH='+root+'/data/planner.db"\nEnvironment="PLAN_PORT=48123"\n');
    assert.equal(canJoinHome(),false);
    assert.equal((await start()).address,'http://127.0.0.1:48123');
    mkdirSync(join(old,'data'),{recursive:true});
    writeFileSync(join(old,'data/planner.db'),'');
    // Either service can be the one that still points to a moved home.
    writeFileSync(isMac ? join(agents,'com.panels.home.plist') : join(units,'com.panels.home.service'),
      isMac ? '<key>PLAN_DB_PATH</key><string>'+old+'/data/planner.db</string><key>PLAN_PORT</key><string>48124</string>'
        : 'Environment="PLAN_DB_PATH='+old+'/data/planner.db"\nEnvironment="PLAN_PORT=48124"\n');
    const previous = 'http://127.0.0.1:48124';
    const newer = 'http://127.0.0.1:48123';
    for (const [active, left] of [[previous, newer], [newer, previous]]) {
      mac.servers[active] = 'here';
      mac.servers[left] = moved;
      assert.equal((await start()).address, active);
    }
    mac.servers[previous] = undefined;
    mac.servers[first] = moved;
    assert.equal((await start()).address, 'http://127.0.0.1:48123');
    mac.servers['http://127.0.0.1:48123'] = undefined;
    assert.equal((await start()).address, 'https://new.example');
    mac.servers[first] = undefined;
    const problem = (await start()).problem;
    assert(problem.includes(old) && problem.includes(root));
    // After a move, the earlier name is a link to the new folder. That is one home.
    rmSync(old,{recursive:true});
    symlinkSync(root,old);
    assert.doesNotMatch((await start()).problem, /found homes in|Setup found/);
    mac.servers['http://127.0.0.1:48123'] = 'here';
    // The home moved out of the earlier folder and kept its service.
    const services = isMac ? agents : units, end = isMac ? '.plist' : '.service';
    const kept = readFileSync(join(services, 'com.regularstaff.home' + end), 'utf8');
    rmSync(join(services, 'com.regularstaff.home' + end));
    rmSync(old, { recursive: true });
    writeFileSync(join(services, 'com.panels.home' + end), kept);
    assert.equal((await start()).address, 'http://127.0.0.1:48123');
  }
  assert.equal(mac.requests(), 0);
});

test('setup refuses a download that a redirect takes off HTTPS', async (t) => {
  const mac = fixture(t);
  mac.storeAt('http://store.example/mac-home.zip');
  assert.equal((await mac.setup.start()).problem, 'GitHub sent the download to an address that is not safe, so it stopped.');
  assert.equal(mac.installed(), null);
});

test('a panels command that is already there stays, and setup says so', async (t) => {
  const mac = fixture(t);
  const home = process.env.HOME;
  process.env.HOME = join(mac.root, '..', 'account');
  t.after(() => { process.env.HOME = home; });
  assert.equal((await mac.setup.start()).kept_command_note, null);
  writeFileSync(join(mac.folder, 'staff-taken'), '');
  assert.equal((await mac.setup.start()).kept_command_note, 'Regular Staff cannot add staff at this path, so use panels instead.');
  rmSync(join(mac.folder, 'staff-taken'));
  const command = join(process.env.HOME, '.local/bin/panels');
  mkdirSync(join(command, '..'), { recursive: true });
  writeFileSync(command, "the person's own command");
  for (const refusal of ['', 'Port 45678 is busy or unavailable.']) {
    mac.refuse(refusal);
    const view = await mac.setup.start();
    assert.equal(view.phase, refusal ? 'failed' : 'done');
    assert.equal(view.kept_command_note,
      `This Mac already has a panels command, and it stays. This home's own command is ${join(mac.root, 'app/bin/panels')}.`);
    assert.equal(mac.installed().skip_command_link, true);
    assert.equal(readFileSync(command, 'utf8'), "the person's own command");
  }
});

test('a Yes joins this Mac to the home with its own version, and a No or a finished join is not asked again', async (t) => {
  const mac = fixture(t);
  for (const [name, value] of [['platform', 'darwin'], ['arch', 'arm64']]) {
    const real = Object.getOwnPropertyDescriptor(process, name);
    Object.defineProperty(process, name, { ...real, value });
    t.after(() => Object.defineProperty(process, name, real));
  }
  const home = 'https://server.fictional.ts.net';
  const credential = 'c'.repeat(43);
  let kept = {};
  let canJoin = true;
  let away = false;
  let machines = [];
  const asked = [];
  const question = new ThisMacQuestion({
    canJoin: () => canJoin,
    read: () => kept,
    write: (next) => { kept = next; },
    identity: async () => 'home-1',
    request: async (url, init) => {
      if (away) throw new TypeError('fetch failed');
      const path = url.slice(home.length);
      asked.push(path);
      if (path === '/api/meta') return Response.json({ app_sha: mac.sha });
      if (path === '/api/machines/join-command') {
        assert.deepEqual(JSON.parse(init.body), { name: 'Pat’s Mac' });
        machines.push(`machine-${asked.length}`);
        return Response.json({ home_url: home, machine_id: machines.at(-1), credential, command: 'unused' });
      }
      const again = machines.find((id) => path === `/api/machines/${id}/credential`);
      return again ? Response.json({ machine_id: again, credential }) : Response.json({ error: { message: 'Machine not found' } }, { status: 404 });
    },
    macName: () => 'Pat’s Mac',
  });
  assert.equal(await question.ask(home, true), true);
  // The question outlives the app, and belongs to this home alone.
  const open = question.open(home);
  assert.equal(open.newHome, true);
  assert.equal(question.open('https://other.fictional.ts.net'), null);

  // A join that stops keeps its machine, so the home does not collect one for each try.
  mac.refuse('Log in to the graphical session of this machine before you join it');
  const stopped = await mac.setup.join(question.homeToJoin(open));
  assert.deepEqual([stopped.phase, stopped.problem], ['failed', 'Log in to the graphical session of this machine before you join it']);
  mac.refuse('');
  const { grant } = question.homeToJoin(open);
  away = true;
  await assert.rejects(grant(), /did not answer/);
  away = false;
  const joined = await mac.setup.join(question.homeToJoin(open));
  assert.deepEqual([joined.phase, joined.address], ['done', home]);
  assert.equal(machines.length, 1);
  assert.equal(question.machine(open), machines[0]);
  const { archive, archive_size, archive_sha256, ...request } = mac.installed();
  assert.deepEqual(request, { home_url: home, machine_id: machines[0], credential, revision: mac.sha, home: os.homedir() });
  assert.ok(archive && archive_size > 0 && archive_sha256);
  assert.ok(!JSON.stringify([kept, mac.views]).includes(credential));

  // The person removed that machine in the home, so a new join makes a new one.
  machines = [];
  assert.equal((await mac.setup.join(question.homeToJoin(open))).phase, 'done');
  assert.equal(machines.length, 1);

  // A join makes its folders early, and a page that opens again must still find the question.
  canJoin = false;
  assert.deepEqual(question.open(home), open);
  assert.equal(await question.ask(home, true), false);
  canJoin = true;
  question.no(open);
  assert.equal(question.open(home), null);
  assert.equal(await question.ask(home, true), false);
  assert.equal(question.machine(open), machines[0], 'a No keeps the machine that the home already has');
});

// GitHub refuses its list to a busy network. Setup must not need it, and must not use it to get
// past a file that fails a check.
test('setup needs no release list, and asks it only when GitHub gives nothing at the fixed address', async (t) => {
  const mac = fixture(t);
  const file = 'installation-files/newest.json';
  const packageFile = `server-${mac.sha}-123-1/mac-home.zip`;
  const asked = () => mac.requested.splice(0).map((url) => new URL(url).hostname);
  mac.fixedAnswers[file] = () => Response.json(mac.publication);
  mac.fixedAnswers[packageFile] = mac.zip;
  assert.equal((await mac.setup.start()).phase, 'done');
  const path = ['github.com', 'github.com', 'release-assets.githubusercontent.com'];
  assert.deepEqual(asked(), [...path, ...path]);
  for (const address of [file, packageFile]) {
    mac.redirects[address] = 'https://github.com/example-owner/example-app/releases/download/other/tag';
    assert.match((await mac.setup.start()).problem, /different release file/);
    assert(!asked().includes('api.github.com'));
    mac.redirects[address] = mac.assets.replace('1820', '18201') + 'file';
    assert.match((await mac.setup.start()).problem, /another repository/);
    assert(!asked().includes('api.github.com'));
    mac.redirects[address] = mac.assets.replace('github-production-release-asset', 'other') + 'file';
    assert.equal((await mac.setup.start()).phase, 'done');
    assert(asked().includes('api.github.com'));
    mac.redirects[address] = `https://github.com/example-owner/example-app/releases/download/${address}`;
    assert.equal((await mac.setup.start()).phase, 'done');
    assert(asked().includes('api.github.com'));
    delete mac.redirects[address];
  }

  for (const refuse of [() => new Response('', { status: 429 }), () => { throw new TypeError('fetch failed'); }]) {
    mac.fixedAnswers[packageFile] = refuse;
    assert.equal((await mac.setup.start()).phase, 'done');
    assert(asked().includes('api.github.com'), 'the list replaces a package that GitHub does not give');
  }

  mac.fixedAnswers[packageFile] = mac.zip;
  const wrongHash = { ...mac.publication, mac_home: { ...mac.publication.mac_home, archive_sha256: 'd'.repeat(64) } };
  for (const [answer, problem] of [
    [() => Response.json(wrongHash), /download is damaged/],
    [() => new Response('{'), /failed its safety check/],
    [() => new Response(null, { status: 302, headers: { location: 'http://store.example/newest.json' } }), /not safe/],
  ]) {
    mac.fixedAnswers[file] = answer;
    const refused = await mac.setup.start();
    assert.equal(refused.phase, 'failed');
    assert.match(refused.problem, problem);
    assert(!asked().includes('api.github.com'), 'a refused file or package never leads to the list');
  }

  // The network ends before GitHub answers, and in the middle of the small file.
  const offline = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
  const cutOff = () => new Response(new ReadableStream({ pull: (stream) => stream.error(new TypeError('terminated')) }));
  mac.githubAnswers(offline);
  assert.equal((await mac.setup.start()).problem, 'The download stopped, because this Mac is offline.');
  let first = true;
  mac.githubAnswers(() => { if (!first) return offline(); first = false; return cutOff(); });
  assert.equal((await mac.setup.start()).problem, 'The download stopped, because this Mac is offline.');
});

// Risk: a lost line ends the setup, or a continued file has a hole, a repeated part or an old address.
test('a download goes on from its last byte at the fixed address, and starts again when the server sends the whole file', async (t) => {
  const mac = fixture(t);
  const bytes = Buffer.from(await mac.zip().arrayBuffer());
  const cut = (from, to) => {
    let sent = false;
    return new ReadableStream({ pull: (stream) => {
      if (sent) return stream.error(new TypeError('terminated'));
      sent = true;
      stream.enqueue(bytes.subarray(from, to));
    } });
  };
  const ranges = [];
  const answers = [
    () => new Response(cut(0, 100)),
    () => new Response(cut(100, 250), { status: 206, headers: { 'content-range': `bytes 100-${bytes.length - 1}/${bytes.length}` } }),
    () => new Response(bytes),
  ];
  mac.fixedAnswers['installation-files/newest.json'] = () => Response.json(mac.publication);
  mac.fixedAnswers[`server-${mac.sha}-123-1/mac-home.zip`] = (init) => { ranges.push(init.headers.Range); return answers.shift()(); };
  const view = await mac.setup.start();
  assert.equal(view.phase, 'done', view.problem);
  assert.equal(view.downloaded, bytes.length);
  assert.deepEqual(ranges, [undefined, 'bytes=100-', 'bytes=250-']);
});

test('a full disk or an old macOS stops the setup before the download, and an old Mac takes no agents', async (t) => {
  const mac = fixture(t);
  const space = t.mock.method(require('node:fs/promises'), 'statfs', async () => ({ bavail: 700_000_000, bsize: 1 }));
  assert.equal((await mac.setup.start()).problem, 'Regular Staff needs 1.1 GB of free disk space. This Mac has 0.7 GB.');
  assert(mac.views.every((view) => view.downloaded === 0));
  space.mock.restore();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  assert.equal(mac.setup.view().mac_too_old, undefined);
  os.release.mock.mockImplementation(() => '23.6.0');
  assert.equal(mac.setup.view().mac_too_old, true);
  assert.equal(canJoinHome(), false);
  assert.equal((await mac.setup.start()).problem, 'Regular Staff needs macOS 15 or newer on this Mac.');
  assert.equal((await mac.setup.join({})).problem, 'Regular Staff needs macOS 15 or newer on this Mac.');
});

// Risk: the installer runs from the app's folder. An app that starts again must not delete it under
// an installer that went on alone.
test('the app removes the folders of stopped installs at its start, and none that a process still uses', async (t) => {
  const mac = fixture(t);
  const temporary = join(mac.folder, 'temporary');
  mkdirSync(temporary);
  for (const name of ['TMPDIR', 'XDG_CACHE_HOME']) {
    const before = process.env[name];
    process.env[name] = temporary;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const folder = (parent, name, { installer, beforeStart } = {}) => {
    mkdirSync(join(parent, name, 'payload'), { recursive: true });
    if (installer) writeFileSync(join(parent, name, `installer-${installer}`), '');
    if (beforeStart) utimesSync(join(parent, name), 1, 1);
  };
  folder(temporary, `panels-this-mac-${gone}-AbC123`, { installer: gone });
  folder(temporary, `panels-this-mac-${gone}-InUse1`, { installer: process.pid, beforeStart: true });
  folder(temporary, `panels-this-mac-${process.pid}-AbC123`);
  folder(temporary, `regular-staff-this-mac-${gone}-AbC123`, { installer: gone });
  folder(temporary, `regular-staff-this-mac-${process.pid}-AbC123`);
  folder(temporary, 'panels-this-mac-AbC123');
  folder(temporary, 'panels-this-mac-old123', { beforeStart: true });
  folder(temporary, 'of-another-program', { beforeStart: true });
  folder(mac.folder, `.panels-home-admission-${gone}-AbC123`);
  folder(mac.folder, `.panels-home-admission-${process.pid}-AbC123`);
  await removeSetupLeftovers();
  assert.deepEqual(readdirSync(temporary).sort(), [
    'of-another-program', `panels-this-mac-${gone}-InUse1`, `panels-this-mac-${process.pid}-AbC123`, 'panels-this-mac-AbC123',
    `regular-staff-this-mac-${process.pid}-AbC123`,
  ].sort());
  assert.deepEqual(readdirSync(mac.folder).filter((name) => name.startsWith('.')), [`.panels-home-admission-${process.pid}-AbC123`]);

  // A real run names its two processes before the installer does its work.
  assert.equal((await mac.setup.start()).phase, 'done');
  const { archive } = mac.installed();
  assert.match(archive, new RegExp(`/regular-staff-this-mac-${process.pid}-\\w{6}/runtime.tar.gz$`));
  assert.equal(readFileSync(join(mac.folder, 'folder-names-installer'), 'utf8'), 'true');
  assert(!existsSync(join(archive, '..')), 'the folder goes with the run');
});

// Risk: silence, a refusal that passes or a sleep of the Mac throws the download away.
test('a download waits through silence, refusals that pass and a sleep, and gives up after 5 minutes awake', async (t) => {
  const mac = fixture(t);
  const bytes = Buffer.from(await mac.zip().arrayBuffer());
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const realNow = Date.now;
  let asleep = 0;
  t.mock.method(Date, 'now', () => realNow() + asleep);
  const turn = () => new Promise((done) => setImmediate(done));
  // The false clock runs only while the setup waits for GitHub. A slow disk then costs no false time.
  let waits = false;
  const run = async () => {
    let ended = null;
    waits = false;
    mac.setup.start().then((view) => { ended = view; });
    while (!ended) {
      for (let turns = 0; turns < 5; turns++) await turn();
      if (waits && !ended) t.mock.timers.tick(500);
    }
    return ended;
  };
  const rest = (body) => new Response(body, { status: 206, headers: { 'content-range': `bytes 100-${bytes.length - 1}/${bytes.length}` } });
  const silent = () => rest(new ReadableStream({}));
  mac.fixedAnswers['installation-files/newest.json'] = () => Response.json(mac.publication);
  const file = `server-${mac.sha}-123-1/mac-home.zip`;
  const start = () => {
    let sent = false;
    return new Response(new ReadableStream({ pull: (stream) => {
      // The setup asks for more only after it wrote the first part.
      if (sent) { waits = true; return new Promise(() => {}); }
      sent = true;
      stream.enqueue(bytes.subarray(0, 100));
    } }, { highWaterMark: 0 }));
  };

  let ranges = [];
  let answers = [
    start,
    () => new Response('', { status: 503 }),
    // The Mac sleeps for an hour: the clock goes on, and no timer does.
    () => { asleep += 3_600_000; return new Response('', { status: 429 }); },
    () => { throw new TypeError('fetch failed'); },
    () => { waits = false; return rest(bytes.subarray(100)); },
  ];
  mac.fixedAnswers[file] = (init) => { ranges.push(init.headers.Range); return answers.shift()(); };
  const view = await run();
  assert.equal(view.phase, 'done', view.problem);
  assert.equal(view.downloaded, bytes.length);
  assert.deepEqual(ranges, [undefined, ...Array(4).fill('bytes=100-')]);
  assert.ok(mac.views.some((shown) => shown.no_connection), 'the page says that there is no connection');
  assert.equal(view.no_connection, undefined);

  // A silent request ends after 15 seconds, and the next one starts 3 seconds later.
  for (const [answer, most, problem] of [
    [silent, 300 / 18, /^The download stopped before its end\. Check the internet connection/],
    [() => new Response('', { status: 503 }), 300 / 3, /^GitHub refused the download \(503\)/],
  ]) {
    let asked = 0;
    mac.fixedAnswers[file] = () => {
      asked += 1;
      if (asked > 200) return new Response('', { status: 404 });
      return asked === 1 ? start() : answer();
    };
    const failed = await run();
    assert.equal(failed.phase, 'failed');
    assert.match(failed.problem, problem);
    assert.ok(asked > most / 2 && asked < most + 5, `${asked} requests`);
  }
});

/** A Mac with an empty account, a closed port, and its own temporary folder. */
function earlyFixture(t) {
  const mac = fixture(t);
  const temporary = join(mac.folder, 'temporary');
  mkdirSync(temporary);
  for (const name of ['TMPDIR', 'XDG_CACHE_HOME']) {
    const before = process.env[name];
    process.env[name] = temporary;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  t.mock.method(os, 'homedir', () => mac.folder);
  for (const [name, value] of [['platform', 'darwin'], ['arch', 'arm64']]) {
    const before = Object.getOwnPropertyDescriptor(process, name);
    Object.defineProperty(process, name, { ...before, value });
    t.after(() => Object.defineProperty(process, name, before));
  }
  const left = () => readdirSync(temporary);
  const until = async (ready) => {
    for (const end = Date.now() + 10_000; !ready(); await new Promise((done) => setTimeout(done, 5)))
      assert(Date.now() < end, 'it did not happen in time');
  };
  /** The unpacked early package, when it is whole. */
  const ready = async () => {
    await until(() => left().length === 1 && existsSync(join(temporary, left()[0], 'payload/server/environments/mac_executor/join_main.ts')));
    await new Promise((done) => setTimeout(done, 100));
    return join(temporary, left()[0]);
  };
  const downloads = () => mac.requested.filter((url) => url === 'https://store.example/mac-home.zip').length;
  /** GitHub sends the package in two parts, the second one when the test lets it. */
  const inTwoParts = async () => {
    const bytes = Buffer.from(await mac.zip().arrayBuffer());
    let rest;
    mac.fixedAnswers['installation-files/newest.json'] = () => Response.json(mac.publication);
    const { source_run: run } = mac.publication;
    mac.fixedAnswers[`server-${run.source_sha}-${run.run_id}-${run.run_attempt}/mac-home.zip`] = (init) => {
      mac.requested.push('https://store.example/mac-home.zip');
      return new Response(new ReadableStream({ start(to) {
        to.enqueue(bytes.subarray(0, bytes.length >> 1));
        init.signal.addEventListener('abort', () => to.error(init.signal.reason));
        rest = () => { to.enqueue(bytes.subarray(bytes.length >> 1)); to.close(); };
      } }), { headers: { 'content-length': String(bytes.length) } });
    };
    return { send: () => rest(), started: () => until(() => rest !== undefined && left().length === 1) };
  };
  return { ...mac, left, ready, downloads, inTwoParts, until };
}

const noTimers = () => !process.getActiveResourcesInfo().includes('Timeout');

test('the choice takes the early download at its start, in the middle or at its end, and shows nothing before', async (t) => {
  for (const point of ['start', 'middle', 'end']) await t.test(point, async (t) => {
    const mac = earlyFixture(t);
    const parts = point === 'middle' ? await mac.inTwoParts() : null;
    const early = mac.setup.startEarlyDownload();
    if (parts) await parts.started();
    if (point === 'end') await mac.ready();
    await early;
    assert.deepEqual(mac.views, []);
    assert.equal(mac.setup.busy, false);
    assert.equal(mac.installed(), null);
    const choice = mac.setup.start();
    if (parts) {
      await mac.until(() => mac.views.some((view) => view.downloaded > 0));
      parts.send();
    }
    assert.equal((await choice).phase, 'done');
    assert.equal(mac.downloads(), 1);
    assert.equal(mac.installed().revision, mac.sha);
    assert.deepEqual(mac.left(), []);
  });
});

test('an early download that failed, is damaged, is old or has too little space gives way to what setup does today', async (t) => {
  await t.test('failed', async (t) => {
    const mac = earlyFixture(t);
    const digest = mac.publication.mac_home.archive_sha256;
    mac.publication.mac_home.archive_sha256 = 'b'.repeat(64);
    await mac.setup.startEarlyDownload();
    await mac.until(() => mac.downloads() === 1);
    await mac.until(() => mac.left().length === 0);
    assert.deepEqual(mac.views, []);
    assert.equal((await mac.setup.start()).problem, 'The download is damaged. Try again.');
    mac.publication.mac_home.archive_sha256 = digest;
    assert.equal((await mac.setup.start()).phase, 'done');
  });
  const damages = {
    'a missing file': (work) => rmSync(join(work, 'payload/server/package.json')),
    'a changed file': (work) => writeFileSync(join(work, 'payload/server/package.json'), '{"type":"modulo"}'),
    'a changed archive': (work) => writeFileSync(join(work, 'runtime.tar.gz'), ''),
    'no folder': (work) => rmSync(work, { recursive: true }),
    'old': () => { const now = Date.now; t.mock.method(Date, 'now', () => now() + 25 * 3_600_000); },
  };
  for (const [name, damage] of Object.entries(damages)) await t.test(name, async (t) => {
    const mac = earlyFixture(t);
    await mac.setup.startEarlyDownload();
    damage(await mac.ready());
    assert.equal((await mac.setup.start()).phase, 'done');
    assert.equal(mac.downloads(), 2);
    assert(mac.views.every((view) => view.problem === null));
    assert.deepEqual(mac.left(), []);
    if (name === 'old') Date.now.mock.restore();
  });
  // Risk: a timer that outlives its download says "No connection" in the next one, and the app cannot end.
  await t.test('its file cannot open', async (t) => {
    const mac = earlyFixture(t);
    const files = require('node:fs/promises');
    const real = files.open;
    let code = 'EACCES';
    t.mock.method(files, 'open', (path, ...rest) => code && path.endsWith('release.zip')
      ? Promise.reject(Object.assign(new Error(`${code}: open '${path}'`), { code })) : real(path, ...rest));
    await mac.setup.startEarlyDownload();
    await mac.until(() => mac.downloads() === 1 && mac.left().length === 0);
    await mac.until(noTimers);
    assert.equal((await mac.setup.start()).problem, 'Regular Staff could not save the download on this Mac. Try again.');
    code = 'ENOSPC';
    assert.equal((await mac.setup.start()).problem, 'This Mac does not have enough free disk space. Free some space, then try again.');
    await mac.until(noTimers);
    code = null;
    assert.equal((await mac.setup.start()).phase, 'done');
  });
  await t.test('the disk is full now, or a server answers now', async (t) => {
    const mac = earlyFixture(t);
    await mac.setup.startEarlyDownload();
    await mac.ready();
    mac.servers['http://127.0.0.1:45678'] = 'here';
    assert.equal((await mac.setup.start()).phase, 'found');
    assert.equal(mac.left().length, 1, 'the person can still choose this Mac');
    delete mac.servers['http://127.0.0.1:45678'];
    t.mock.method(require('node:fs/promises'), 'statfs', async () => ({ bavail: 700_000_000, bsize: 1 }));
    assert.match((await mac.setup.start()).problem, /^Regular Staff needs 1\.1 GB of free disk space/);
    assert.equal(mac.installed(), null);
    assert.deepEqual(mac.left(), []);
  });
});

test('another choice, a join or a quit throws the early download away', async (t) => {
  for (const [name, leave] of Object.entries({
    'another choice': (mac) => mac.setup.dropEarlyDownload(),
    'a join': (mac) => mac.setup.join({}),
    'a quit': (mac) => { mac.setup.leaveEarlyDownload(); },
    'a stop': async (mac) => { const choice = mac.setup.start(); await mac.setup.stop(); await choice; },
  })) for (const point of ['middle', 'end']) await t.test(`${name}, ${point}`, async (t) => {
    const mac = earlyFixture(t);
    const parts = point === 'middle' ? await mac.inTwoParts() : null;
    await mac.setup.startEarlyDownload();
    if (parts) await parts.started(); else await mac.ready();
    await leave(mac);
    await mac.until(() => mac.left().length === 0);
    await mac.until(noTimers);
    await mac.setup.startEarlyDownload();
    assert.equal(mac.downloads(), 1, 'it starts once');
  });
});

// Risk: an app next to a home, a joined machine or half a removal downloads a home that nobody asked for.
test('nothing downloads early where Regular Staff can be, and start files of other programs do not count', async (t) => {
  const agents = 'Library/LaunchAgents';
  const binary = (text) => Buffer.concat([Buffer.from('bplist00\xd1\x01\x02', 'latin1'), text]);
  const file = (path, content = '') => (mac) => {
    mkdirSync(join(mac.folder, path, '..'), { recursive: true });
    writeFileSync(join(mac.folder, path), content);
  };
  const folder = (path) => (mac) => mkdirSync(join(mac.folder, path), { recursive: true });
  const link = (target, name) => (mac) => { folder(agents)(mac); symlinkSync(target, join(mac.folder, agents, name)); };
  const signs = {
    'a home': folder('PanelsHome/data'),
    'a numbered home': folder('PanelsHome-2'),
    'a removal that did not end': folder('PanelsHome.removing'),
    'a removal whose folder stays': folder('PanelsHome.removed'),
    'an installer at work': folder(`.panels-home-admission-${process.pid}-AbC123`),
    'a joined machine': folder('Library/Application Support/Panels/executor-typescript'),
    'a command': file('.local/bin/panels'),
    'the job of a home in another folder, on a disk that is away': link('/Volumes/Work/staff/agents/my.staff.plist', 'my.staff.plist'),
    'the installer of a home update': link('/Volumes/Work/staff/data/update-agent/installer.plist', 'my.staff.installer.plist'),
    'a machine update': file(`${agents}/panels-machine-update-1.plist`),
    'a start file as text': file(`${agents}/my.staff.plist`, '<key>PLAN_DB_PATH</key>'),
    'a binary start file': file(`${agents}/my.staff.plist`, binary(Buffer.from('PLAN_EXECUTOR_ROOT'))),
    'a binary start file with other letters': file(`${agents}/my.staff.plist`, binary(Buffer.from('/Users/ü/PanelsHome/app'.replace('PanelsHome', 'Library/Application Support/PanelsHome'), 'utf16le').swap16())),
    'a server': async (mac, t) => {
      const server = require('node:net').createServer();
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      t.after(() => server.close());
      mac.place.address = `http://127.0.0.1:${server.address().port}`;
    },
    // An administrator reads every file, so the test says no itself.
    'a start file that the app may not open': (mac, t) => {
      file(`${agents}/other.plist`)(mac);
      const fs = require('node:fs'), read = fs.readFileSync;
      t.mock.method(fs, 'readFileSync', (path, ...more) => {
        if (String(path).endsWith('other.plist')) throw Object.assign(new Error('no'), { code: 'EACCES' });
        return read(path, ...more);
      });
    },
  };
  for (const [name, make] of Object.entries(signs)) await t.test(name, async (t) => {
    const mac = earlyFixture(t);
    await make(mac, t);
    await mac.setup.startEarlyDownload();
    assert.equal(mac.requests(), 0);
  });
  await t.test('start files of other programs', async (t) => {
    const mac = earlyFixture(t);
    file(`${agents}/com.other.plist`, binary(Buffer.from('/Applications/Other.app')))(mac);
    link('/Volumes/Gone/other.plist', 'com.gone.plist')(mac);
    folder(`${agents}/a folder`)(mac);
    await mac.setup.startEarlyDownload();
    await mac.ready();
    await mac.setup.dropEarlyDownload();
  });
});
