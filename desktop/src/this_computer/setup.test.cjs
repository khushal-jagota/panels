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

const { ThisMacQuestion } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'this_computer/question.js'));
const { canJoinHome, removeSetupLeftovers, ThisMacSetup } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'this_computer/setup.js'));
const MARK = 'installation-unfinished.json';

/** The installer stand-in records its request and answers as the test asks. */
const INSTALLER = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const request = JSON.parse(readFileSync(0, 'utf8'));
const folder = process.env.PANELS_TEST_SETUP_FOLDER;
writeFileSync(folder + '/folder-names-installer', String(existsSync('installer-' + process.pid)));
writeFileSync(folder + '/request.json', JSON.stringify(request));
console.log('Starting Regular Staff.');
const refusal = readFileSync(folder + '/refusal', 'utf8');
if (refusal) { console.error('Home setup refused: ' + refusal); process.exitCode = 1; }
else console.log('Installed Regular Staff at ' + request.root + '.\\nNext steps: see ops/mac-home/installation.md, After the install.');
`;

function fixture(t) {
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
  const archive = join(folder, 'home.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', payload, '.']);
  const zip = join(folder, 'mac-home.zip');
  execFileSync('python3', ['-c', 'import sys, zipfile; zipfile.ZipFile(sys.argv[1], "w").write(sys.argv[2], "home.tar.gz")', zip, archive]);
  writeFileSync(join(folder, 'refusal'), '');

  const root = join(folder, 'PanelsHome');
  const changed = {
    PANELS_THIS_MAC_TEST_ROOT: root, PANELS_THIS_MAC_TEST_SERVICE: 'com.panels.test.setup',
    PANELS_TEST_SETUP_FOLDER: folder, SHELL: '',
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
    tag_name: `server-${sha}-123-1`, target_commitish: sha, draft: false, prerelease: false,
    published_at: '2026-01-01T00:00:00Z',
    assets: [{ id: 7, name: 'publication.json' }, { id: 42, name: 'mac-home.zip', size: readFileSync(zip).length }, { id: 43, name: 'app.zip' }, { id: 44, name: 'mac.zip' }],
  };
  const publication = {
    source_run: {
      repository: 'khushal-jagota/panels', event: 'push', ref: 'refs/heads/main', workflow_path: workflow,
      workflow_ref: `khushal-jagota/panels/${workflow}@refs/heads/main`, source_sha: sha, run_id: '123', run_attempt: '1',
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
  const fixed = 'https://github.com/khushal-jagota/panels/releases/download/';
  const fixedAnswers = {};
  let answer = null;
  const views = [];
  let store = 'https://store.example/mac-home.zip';
  /** What answers at each address of this Mac. */
  const servers = {};
  const setup = new ThisMacSetup({
    localAddress: () => 'http://127.0.0.1:45678',
    answers: async (address) => servers[address] === 'here',
    moved: async (address) => servers[address]?.problem ? servers[address] : null,
    fetch: async (url, init) => {
      requested.push(url);
      if (answer) return typeof answer === 'function' ? answer() : answer;
      if (url.startsWith(fixed)) return fixedAnswers[url.slice(fixed.length)]?.(init) ?? new Response('', { status: 404 });
      if (url.includes('releases?')) return Response.json([release]);
      if (url.endsWith('assets/7')) return Response.json(publication);
      if (url.endsWith('assets/42') || url.endsWith('assets/44')) return new Response(null, { status: 302, headers: { location: store } });
      assert.equal(url, 'https://store.example/mac-home.zip');
      return new Response(readFileSync(zip));
    },
    changed: (view) => views.push(view),
  });
  return {
    root, setup, sha, servers, folder, views,
    requests: () => requested.length,
    requested,
    /** What GitHub gives at the fixed addresses, by the path after `releases/download/`. */
    fixedAnswers,
    publication,
    zip: () => new Response(readFileSync(zip)),
    githubAnswers: (response) => { answer = response; },
    storeAt: (address) => { store = address; },
    refuse: (text) => writeFileSync(join(folder, 'refusal'), text),
    installed: () => existsSync(join(folder, 'request.json')) ? JSON.parse(readFileSync(join(folder, 'request.json'), 'utf8')) : null,
  };
}

test('setup hands the checked release to its installer, and shows what the installer refuses', async (t) => {
  const mac = fixture(t);
  assert.deepEqual(await mac.setup.start(), {
    ...mac.setup.view(), phase: 'done', address: 'http://127.0.0.1:45678', detail: 'Starting Regular Staff.', problem: null,
  });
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
  assert.deepEqual(asked(), ['github.com', 'github.com']);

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
  folder(temporary, 'panels-this-mac-AbC123');
  folder(temporary, 'panels-this-mac-old123', { beforeStart: true });
  folder(temporary, 'of-another-program', { beforeStart: true });
  folder(mac.folder, `.panels-home-admission-${gone}-AbC123`);
  folder(mac.folder, `.panels-home-admission-${process.pid}-AbC123`);
  await removeSetupLeftovers();
  assert.deepEqual(readdirSync(temporary).sort(), [
    'of-another-program', `panels-this-mac-${gone}-InUse1`, `panels-this-mac-${process.pid}-AbC123`, 'panels-this-mac-AbC123',
  ].sort());
  assert.deepEqual(readdirSync(mac.folder).filter((name) => name.startsWith('.')), [`.panels-home-admission-${process.pid}-AbC123`]);

  // A real run names its two processes before the installer does its work.
  assert.equal((await mac.setup.start()).phase, 'done');
  const { archive } = mac.installed();
  assert.match(archive, new RegExp(`/panels-this-mac-${process.pid}-\\w{6}/runtime.tar.gz$`));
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
