// Sets up a throwaway Ubuntu 24.04 runner over SSH, as the Mac app does a person's server.
// Real: the setup script, the public release, OpenSSH, sudo, systemd, apt, git and Tailscale's
// install script. Private and fictional: the accounts, on a Headscale server in this runner.
// Never run it on a machine that you keep. It adds users, services and packages.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'This proof needs a throwaway hosted runner');
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const folder = resolve(process.argv[2]);
const evidence = join(folder, 'evidence');
mkdirSync(evidence, { recursive: true });
mkdirSync(join(folder, 'tools'));

const PASSWORD = 'fictional-password-7d1c';
const JOB = 'regular-staff-setup.service';
const RUN = '/run/regular-staff-setup';
const NOTE = '/var/lib/regular-staff-setup/unfinished';
const HOME = '/home/regularstaff/.local/share/regular-staff-home';
const HEADSCALE = 'http://127.0.0.1:8080';

const withoutSignIn = (text) => text.replaceAll(/http:\/\/127\.0\.0\.1:8080\/[^\s"]+/g, '[private sign-in]');
const say = (text) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${withoutSignIn(text)}`;
  console.log(line);
  appendFileSync(join(evidence, 'steps.log'), `${line}\n`);
};
const root = (...command) => execFileSync('sudo', command, { encoding: 'utf8' }).trim();
const rootInput = (input, ...command) => execFileSync('sudo', command, { encoding: 'utf8', input });
const succeeds = (...command) => spawnSync('sudo', command, { stdio: 'ignore' }).status === 0;
const jobState = () => root('systemctl', 'show', '--property=ActiveState', '--value', JOB);
async function until(what, check, seconds = 60) {
  for (let waited = 0; !(await check()); waited += 1) {
    assert.ok(waited < seconds, `Waited ${seconds} seconds until ${typeof what === 'function' ? what() : what}`);
    await delay(1000);
  }
}
async function download(url, sha256, name) {
  const bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, url);
  writeFileSync(join(folder, 'tools', name), bytes, { mode: 0o700 });
  return join(folder, 'tools', name);
}
function start(name, command, ...options) {
  const log = openSync(join(folder, `${name}.log`), 'a');
  const child = spawn(command, options, { stdio: ['ignore', log, log] });
  process.on('exit', () => child.kill());
}

// The app's own code.
const build = join(folder, 'build');
execFileSync(process.execPath, [join(desktop, 'node_modules/typescript/bin/tsc'), '-p', desktop, '--outDir', build]);
process.env.NODE_PATH = join(desktop, 'node_modules');
createRequire(import.meta.url)('node:module').Module._initPaths();
const { setUpServer } = createRequire(import.meta.url)(join(build, 'server_setup.js'));
const script = readFileSync(join(desktop, '../scripts/regular_staff_server_setup.sh'), 'utf8');

// A private Tailscale control server with two fictional people.
const headscaleProgram = await download(
  'https://github.com/juanfont/headscale/releases/download/v0.29.8/headscale_0.29.8_linux_amd64',
  '4f55dc066924bdc234a4b300c7330df4fbd89d42ba180176b6335d4a3c19759b', 'headscale');
const headscaleConfig = join(folder, 'headscale.json');
writeFileSync(join(folder, 'policy.json'), JSON.stringify({
  acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
  nodeAttrs: [{ target: ['autogroup:member'], attr: ['https'] }],
}));
writeFileSync(headscaleConfig, JSON.stringify({
  server_url: HEADSCALE, listen_addr: '127.0.0.1:8080', metrics_listen_addr: '127.0.0.1:9090',
  grpc_listen_addr: '127.0.0.1:50443', unix_socket: join(folder, 'headscale.sock'), unix_socket_permission: '0700',
  noise: { private_key_path: join(folder, 'noise.key') },
  prefixes: { v4: '100.64.0.0/10', allocation: 'sequential' },
  derp: { server: { enabled: false }, urls: ['https://controlplane.tailscale.com/derpmap/default'] },
  database: { type: 'sqlite', sqlite: { path: join(folder, 'headscale.db') } },
  policy: { mode: 'file', path: join(folder, 'policy.json') },
  dns: { magic_dns: true, base_domain: 'fictional.test', override_local_dns: false },
  disable_check_updates: true,
}));
const headscale = (...command) =>
  JSON.parse(execFileSync(headscaleProgram, ['-c', headscaleConfig, '-o', 'json', ...command], { encoding: 'utf8' }));
start('headscale', headscaleProgram, '-c', headscaleConfig, 'serve');
await until('Headscale answers', () => fetch(`${HEADSCALE}/health`).then((r) => r.ok, () => false));
const [pat, other] = ['pat', 'other'].map((name) => headscale('users', 'create', name, '--email', `${name}@example.com`));
// A failed execFileSync includes its arguments in the error. Never log a test key.
function signIn(user, program, args) {
  const key = headscale('preauthkeys', 'create', '--user', String(user.id)).key;
  assert.ok(typeof key === 'string' && key.length > 0);
  const result = spawnSync(program, [...args, '--login-server', HEADSCALE, '--auth-key', key], { stdio: 'ignore' });
  assert.equal(result.status, 0, 'test network sign-in failed');
}
const approve = (address, user) =>
  headscale('auth', 'register', '--auth-id', new URL(address).pathname.split('/').at(-1), '--user', user.name);

// This Mac's stand-in: a second Tailscale with its own folder, signed in as Pat.
const archive = await download('https://pkgs.tailscale.com/stable/tailscale_1.106.6_amd64.tgz',
  'c5913f5e0ffe507759df6bdc318c6668b808dd798dd48ccdb085403c3b702eb7', 'tailscale.tgz');
execFileSync('tar', ['-xzf', archive, '-C', join(folder, 'tools'), '--strip-components=1']);
const macSocket = join(folder, 'mac.sock');
start('mac', join(folder, 'tools/tailscaled'), '--tun=userspace-networking', '--port=0', `--socket=${macSocket}`,
  `--statedir=${join(folder, 'mac')}`);
const macTailscale = [join(folder, 'tools/tailscale'), `--socket=${macSocket}`];
await delay(3000);
signIn(pat, macTailscale[0], [macTailscale[1], 'up', '--hostname', 'mac']);

// The person's server: password sign-in for an account that is neither root nor ubuntu.
root('useradd', '--create-home', '--shell', '/bin/bash', '--groups', 'sudo', 'debian');
rootInput(`debian:${PASSWORD}\n`, 'chpasswd');
rootInput('PasswordAuthentication yes\nKbdInteractiveAuthentication no\nPermitRootLogin no\n',
  'tee', '/etc/ssh/sshd_config.d/00-server-setup-proof.conf');
root('mkdir', '-p', '/run/sshd');
root('systemctl', 'restart', 'ssh');

// An empty server has no git and no package lists. The runner's own git is from another source.
root('sh', '-c', `rm -f /etc/apt/sources.list.d/*git-core*; DEBIAN_FRONTEND=noninteractive apt-get purge --yes --quiet git git-man git-lfs
  rm -rf /var/lib/apt/lists/*`);
assert.ok(!succeeds('sh', '-c', 'command -v git'), 'no git');

let tries = 0;
async function setUp(expected, { key = false, timeZone = 'Europe/Berlin', onEvent, signal, cancelInUpload, ...more } = {}) {
  const password = key ? undefined : (more.password ?? PASSWORD);
  const number = (tries += 1);
  const began = Date.now();
  const events = [];
  const result = await setUpServer({
    host: '127.0.0.1', password, timeZone, loginServer: HEADSCALE,
    get script() { cancelInUpload?.abort(); return script; },
    serversFile: join(folder, 'servers.json'), knownHostsFile: join(folder, 'known_hosts'), tailscaleCommand: macTailscale,
  }, (event) => { events.push(event); onEvent?.(event); }, signal ?? cancelInUpload?.signal);
  const text = JSON.stringify({ number, seconds: (Date.now() - began) / 1000, result, events }, null, 1);
  assert.ok(!text.includes(PASSWORD));
  writeFileSync(join(evidence, `try-${number}-${result.name}.json`), withoutSignIn(text));
  say(`try ${number}: ${result.name} after ${Math.round((Date.now() - began) / 1000)} s. ${result.detail ?? ''}`);
  assert.equal(result.name, expected);
  return { result, events };
}
const untouched = () => {
  assert.ok(!succeeds('id', 'regularstaff'), 'no regularstaff user');
  assert.ok(!succeeds('test', '-e', '/var/lib/regular-staff-setup'), 'no note');
  assert.ok(!succeeds('sh', '-c', 'command -v tailscale'), 'no Tailscale');
};
/** Root's files for the setup, and what the job's processes were given. None may hold the password. */
const checkSecrecy = () => {
  const seen = root('sh', '-c', `systemctl show ${JOB}; cat ${RUN}/* 2>/dev/null; cat ${RUN}/private/* 2>/dev/null;
    for p in $(cat /sys/fs/cgroup/system.slice/${JOB}/cgroup.procs); do cat /proc/$p/environ /proc/$p/cmdline; done 2>/dev/null; true`);
  assert.ok(seen.includes(JOB) && seen.includes('setup.sh'), 'the job was inspected');
  assert.ok(!seen.includes(PASSWORD), 'the job never got the password');
  assert.equal(root('stat', '-c', '%U %a', `${RUN}/log`), 'root 600');
  assert.equal(root('stat', '-c', '%U %a', RUN), 'root 700');
};
const noAddressLeft = () => {
  assert.ok(!succeeds('grep', '-rqE', 'https?://127\\.0\\.0\\.1:8080/', `${RUN}/log`, `${RUN}/result`), 'no sign-in link');
  assert.ok(!succeeds('test', '-e', `${RUN}/open`));
  assert.ok(!succeeds('test', '-e', `${RUN}/private`));
};
const jobEnds = () => until('the job ended', () => ['inactive', 'failed'].includes(jobState()), 900);

say('Sign-in refusals from a real OpenSSH');
await setUp('wrong-password', { password: 'not-the-password' });
root('chage', '--lastday', '0', 'debian');
await setUp('password-expired');
root('chage', '--lastday', '-1', 'debian');

say('An SSH agent with many keys: the third name still gets its turn');
const sshFolder = join(process.env.HOME, '.ssh');
mkdirSync(sshFolder, { recursive: true, mode: 0o700 });
const makeKey = (path) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path]);
makeKey(join(sshFolder, 'id_ed25519'));
process.env.SSH_AUTH_SOCK = join(folder, 'agent.sock');
start('agent', 'ssh-agent', '-D', '-a', process.env.SSH_AUTH_SOCK);
await delay(1000);
for (let number = 1; number <= 7; number += 1) {
  makeKey(join(folder, `agent-key-${number}`));
  execFileSync('ssh-add', ['-q', join(folder, `agent-key-${number}`)]);
}
root('install', '-d', '-m', '700', '-o', 'debian', '/home/debian/.ssh');
root('install', '-m', '600', '-o', 'debian', join(sshFolder, 'id_ed25519.pub'), '/home/debian/.ssh/authorized_keys');
// The key signs in as debian. sudo then wants a password, which nobody gave.
await setUp('not-an-administrator', { key: true });
delete process.env.SSH_AUTH_SOCK;

say('Something in the way: nothing changes');
const foreignHome = join(process.env.HOME, '.local/share/panels-home');
mkdirSync(foreignHome, { recursive: true });
await setUp('home-exists');
untouched();
execFileSync('rmdir', [foreignHome]);
const listener = spawn('python3', ['-m', 'http.server', '--bind', '127.0.0.1', '8767'], { stdio: 'ignore' });
await delay(2000);
await setUp('port-in-use');
untouched();
listener.kill();
root('mkdir', '/home/regularstaff');
root('mount', '-t', 'tmpfs', '-o', 'size=100m', 'tmpfs', '/home/regularstaff');
await setUp('too-small');
untouched();
root('umount', '/home/regularstaff');
root('rmdir', '/home/regularstaff');

say('A lost connection does not stop the work, and one setup runs at a time');
// The installer comes from main, so it can still say the older line.
const INSTALLER_STARTED = /^(Looking for the newest version|Host prerequisites passed)/;
const installing = (then) => {
  let done = false;
  return (event) => {
    if (done || event.kind !== 'output' || !INSTALLER_STARTED.test(event.line)) return;
    done = true;
    then();
  };
};
await setUp('connection-lost', {
  onEvent: installing(() => { checkSecrecy(); root('pkill', '-KILL', '-u', 'debian', 'sshd'); }),
});
assert.equal(jobState(), 'active');
await setUp('busy', { timeZone: 'Europe/Paris' });
// An earlier try of this Mac lost its connection, and its job still works.
await setUp('still-running', { timeZone: 'Europe/Paris', cancelInUpload: new AbortController() });
assert.equal(jobState(), 'active', "a cancel leaves another request's setup alone");
await setUp('still-running', { signal: AbortSignal.abort() });
assert.equal(jobState(), 'active');
const beside = spawnSync('sudo', ['sh', join(desktop, '../scripts/regular_staff_server_setup.sh')], { encoding: 'utf8' });
assert.match(beside.stderr, /refused: Another setup is running/);
assert.equal(jobState(), 'active', 'a setup in a terminal leaves the job alone');

say('Cancel stops the work, and the installer undoes its part');
const cancel = new AbortController();
await setUp('canceled', { signal: cancel.signal, onEvent: installing(() => setTimeout(() => cancel.abort(), 8000)) });
await jobEnds();
assert.match(root('cat', `${RUN}/result`), /refused stopped The setup on the server was stopped/);
assert.ok(!succeeds('test', '-e', HOME), 'no half home');
// The note can already name the home that the installer then removed.
assert.match(root('cat', NOTE), /^user=regularstaff\nfolder=\/home\/regularstaff\/\S+\nhome=(none$|\d+ )/);
assert.equal(root('stat', '-c', '%U %a', NOTE), 'root 600');

await setUp('connection-lost', { onEvent: installing(() => root('pkill', '-KILL', '-u', 'debian', 'sshd')) });
assert.equal(jobState(), 'active');
await setUp('canceled', { cancelInUpload: new AbortController() });
assert.notEqual(jobState(), 'active', 'an early cancel stops what the last try left behind');
await jobEnds();
await setUp('canceled', { signal: AbortSignal.abort() });
assert.ok(!succeeds('test', '-e', HOME));

say('An install that ends without its script still belongs to the setup: a terminal that drops');
root('sh', '-c', 'cp /etc/hosts /etc/hosts.proof && echo "127.0.0.1 tailscale.com" >>/etc/hosts');
let leastDisk = Infinity;
const freeDisk = () => Number(execFileSync('df', ['--output=avail', '-B1M', '/home'], { encoding: 'utf8' }).split('\n')[1]);
const diskBefore = freeDisk();
const measure = setInterval(() => { leastDisk = Math.min(leastDisk, freeDisk()); }, 1000);
const INSTALLER = '[p]ayload/server/installation/home_main.ts';
const installerRuns = () => succeeds('pgrep', '-f', INSTALLER);
/** The next try goes on with the home. It reaches the Tailscale download, which fails here. */
const continues = async () => {
  assert.match(root('cat', NOTE), /^home=\d+ \d{4}-.*\nsettings=[0-9a-f]{64}$/m);
  const { events } = await setUp('tailscale-not-installed');
  assert.ok(events.some((event) => event.line === 'Continue a setup that did not finish.'));
  assert.ok(succeeds('test', '-e', `${HOME}/data/config.yaml`));
  assert.ok(!events.some((event) => /^No services need to be restarted/.test(event.line)), 'needrestart did not run');
  return events.some((event) => event.line === 'Install git.');
};
/** As the home's account, with the PATH that its machine service really has. */
const asService = (...command) => {
  const pid = root('systemctl', '--user', '-M', 'regularstaff@', 'show', '--property=MainPID', '--value', 'com.regularstaff.home.machine.service');
  const path = root('cat', `/proc/${pid}/environ`).split('\0').find((entry) => entry.startsWith('PATH='));
  return root('runuser', '-u', 'regularstaff', '--', 'env', '-i', '-C', '/home/regularstaff', 'HOME=/home/regularstaff', path, ...command);
};
const APT_SLEEP = '/etc/apt/apt.conf.d/99-server-setup-proof';
root('install', '-m', '644', join(desktop, '../scripts/regular_staff_server_setup.sh'), '/srv/setup.sh');
const dropped = spawn('ssh', ['-tt', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
  '-o', 'IdentitiesOnly=yes', '-i', join(sshFolder, 'id_ed25519'), 'debian@127.0.0.1', "sudo -p 'sudo asks' sh /srv/setup.sh"]);
let droppedOutput = '';
dropped.stdout.on('data', (text) => {
  if (!droppedOutput.includes('sudo asks') && String(text).includes('sudo asks')) dropped.stdin.write(`${PASSWORD}\n`);
  droppedOutput += text;
});
const droppedEnded = new Promise((done) => dropped.on('close', done));
await until(() => `the terminal's installer runs: ${droppedOutput}`, installerRuns, 300);
root('pkill', '-KILL', '-u', 'debian', 'sshd');
await droppedEnded;
assert.ok(installerRuns(), 'the installer outlives the terminal');
await until('the setup of the dropped terminal ended', () => !succeeds('pgrep', '-f', '[/]srv/setup.sh') && !installerRuns(), 300);

say('Without git: a failed install ends with its own result and keeps the home');
const homeKept = () => root('stat', '-c', '%i %w', HOME);
const homeWithoutGit = homeKept();
root('mv', '/etc/apt/sources.list.d/ubuntu.sources', '/srv/ubuntu.sources');
rootInput('#!/bin/sh\nexit 1\n', 'tee', '/usr/local/bin/git');
root('chmod', '755', '/usr/local/bin/git');
const failed = await setUp('git-not-installed');
assert.match(failed.result.detail, /The git in \/usr\/local\/bin\/git does not run\.$/);
root('rm', '/usr/local/bin/git');
assert.ok(failed.events.some((event) => event.line === 'The install of git failed on try 2.'));
root('mv', '/srv/ubuntu.sources', '/etc/apt/sources.list.d/ubuntu.sources');

say('A cancel lets the install of git finish');
rootInput('DPkg::Pre-Invoke {"sleep 20";};\n', 'tee', APT_SLEEP);
const cancelGit = new AbortController();
await setUp('canceled', {
  signal: cancelGit.signal,
  onEvent: (event) => {
    if (event.kind === 'output' && event.line.startsWith('The following NEW packages')) setTimeout(() => cancelGit.abort(), 5_000);
  },
});
assert.equal(jobState(), 'deactivating');
assert.ok(succeeds('pgrep', '-x', 'apt-get'), 'the install of git still runs after the cancel');
await jobEnds();
root('rm', APT_SLEEP);
assert.equal(root('dpkg', '--audit'), '');
assert.match(root('cat', `${RUN}/result`), /refused stopped The setup on the server was stopped/);
say(`${asService('git', '--version')} from Ubuntu's own packages: ${root('dpkg-query', '--show', 'git')}`);
asService('git', 'clone', '--quiet', 'https://github.com/octocat/Hello-World.git', 'cloned');
assert.ok(succeeds('test', '-f', '/home/regularstaff/cloned/README'));

say('A hard stop in the middle of the unpack of git blocks apt, and the next try repairs it');
root('sh', '-c', `DEBIAN_FRONTEND=noninteractive apt-get purge --yes --quiet git
  apt-get install --yes --quiet git >/dev/null 2>&1 &
  timeout 60 sh -c 'until ls /usr/lib/git-core/*.dpkg-new >/dev/null 2>&1; do :; done'
  pkill -KILL -x 'apt-get|dpkg'; wait`);
const blocked = spawnSync('sudo', ['apt-get', 'install', '--yes', 'git'], { encoding: 'utf8' });
assert.match(blocked.stderr, /dpkg was interrupted, you must manually run/);
say(`dpkg: ${root('dpkg-query', '--show', '--showformat=${Status}', 'git')}. apt: ${blocked.stderr.trim()}`);
assert.equal(await continues(), true);
asService('git', '--version');
assert.equal(root('dpkg', '--audit'), '');

say("A git that only root can run counts as missing, and the next try repairs it");
root('chmod', '700', '/usr/bin/git');
assert.throws(() => asService('git', '--version'));
assert.equal(await continues(), true);
asService('git', '--version');

say('A git that runs stays, also if the PATH of the service cannot be read');
rootInput('#!/bin/sh\ncase "$*" in *=Environment*) exit 1 ;; esac\nexec /usr/bin/systemctl "$@"\n', 'tee', '/usr/local/bin/systemctl');
root('chmod', '755', '/usr/local/bin/systemctl');
assert.equal(await continues(), false);
root('rm', '/usr/local/bin/systemctl');
assert.equal(homeKept(), homeWithoutGit);

say('An install that ends without its script still belongs to the setup: a stop just after the home is ready');
const homeUser = root('id', '-u', 'regularstaff');
root('loginctl', 'disable-linger', 'regularstaff');
root('systemctl', 'stop', `user@${homeUser}.service`);
root('userdel', '--remove', 'regularstaff');
root('rm', NOTE);
// The installer also refuses a port whose last connections are still closing.
const portIsQuiet = () => spawnSync('python3', ['-c', 'import socket; socket.socket().bind(("127.0.0.1", 8767))'],
  { stdio: 'ignore' }).status === 0;
await until('port 8767 is quiet', portIsQuiet, 180);
const stopReady = new AbortController();
await setUp('canceled', {
  signal: stopReady.signal,
  onEvent: installing(async () => {
    await until('the installer runs', installerRuns, 300);
    await delay(1000); // It got its request.
    // The download's own program waits here, so that the stop always meets it after the install.
    root('pkill', '-STOP', '-u', 'regularstaff', '-f', '[p]anels_install.py home');
    await until('the home is ready', () => !installerRuns(), 300);
    stopReady.abort();
  }),
});
await jobEnds();
assert.match(root('cat', `${RUN}/result`), /refused stopped The setup on the server was stopped/);
// Only the service's PATH finds this git. It stays as it is, and no other one is installed.
root('mv', '/usr/bin/git', '/srv/git');
root('ln', '-s', '/srv/git', '/home/regularstaff/.local/bin/git');
assert.equal(await continues(), false);
assert.ok(!succeeds('test', '-e', '/usr/bin/git'));
root('rm', '/home/regularstaff/.local/bin/git');
root('mv', '/srv/git', '/usr/bin/git');
clearInterval(measure);
root('mv', '/etc/hosts.proof', '/etc/hosts');

say('A home that this setup made, but that somebody changed since, is left alone');
/** How the released home answers a caller on the server itself. */
const loopbackAnswer = async () => (await (await fetch('http://127.0.0.1:8767/api/machines/join-command', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
})).json()).error.code;
assert.equal(await loopbackAnswer(), 'validation', 'before the sign-in, loopback is the owner');
const config = () => root('cat', `${HOME}/data/config.yaml`);
const configBefore = config();
const homeState = () => [config(), root('stat', '-c', '%Y %i', `${HOME}/data/config.yaml`),
  root('systemctl', '--user', '-M', 'regularstaff@', 'show', '--property=MainPID', 'com.regularstaff.home.service')].join('\n');
const unchanged = async () => {
  const before = homeState();
  await setUp('home-exists', { timeZone: 'Europe/Paris' });
  assert.ok(homeState() === before, 'setup changed the home');
};
assert.match(root('cat', NOTE), /^home=\d+ \d{4}-.*\nsettings=[0-9a-f]{64}$/m);
root('cp', '-p', `${HOME}/data/config.yaml`, `${HOME}/data/config.kept`);
root('sh', '-c', `echo ' ' >>${HOME}/data/config.yaml`); // A person finished it by hand.
await unchanged();
root('mv', `${HOME}/data/config.kept`, `${HOME}/data/config.yaml`);
root('mv', HOME, `${HOME}.kept`); // A person removed it and installed again, with the same settings.
root('install', '-d', '-o', 'regularstaff', HOME, `${HOME}/data`);
root('cp', '-p', `${HOME}.kept/data/config.yaml`, `${HOME}/data/config.yaml`);
await unchanged();
root('rm', '-r', HOME);
root('mv', `${HOME}.kept`, HOME);

say('The next try waits for other package tools, and a cancel lets the package install finish');
const HOLD = 'import fcntl,time; f=open("/var/lib/dpkg/lock-frontend","r+b"); fcntl.lockf(f,fcntl.LOCK_EX); time.sleep(25)';
spawn('sudo', ['python3', '-c', HOLD], { stdio: 'ignore' });
await delay(1000);
// apt waits here before it unpacks, and a stop signal must not reach this wait.
rootInput('DPkg::Pre-Invoke {"sleep 20";};\n', 'tee', APT_SLEEP);
const cancelPackages = new AbortController();
const packagesBegan = Date.now();
await setUp('canceled', {
  signal: cancelPackages.signal,
  onEvent: (event) => {
    if (event.kind !== 'output' || !/^\++ apt-get install .*tailscale /.test(event.line)) return;
    assert.ok(Date.now() - packagesBegan > 20_000, 'the setup waited for the package lock');
    setTimeout(() => cancelPackages.abort(), 5_000);
  },
});
assert.equal(jobState(), 'deactivating');
assert.ok(succeeds('pgrep', '-x', 'apt-get'), 'the package install still runs after the cancel');
await jobEnds();
assert.equal(root('dpkg-query', '--show', '--showformat=${Status}', 'tailscale'), 'install ok installed');
assert.equal(root('dpkg', '--audit'), '');
assert.match(root('cat', `${RUN}/result`), /refused stopped The setup on the server was stopped/);
root('rm', APT_SLEEP);

say('The next try continues, and refuses another account');
const signInAs = (user) => (event) => {
  if (event.kind !== 'open' || event.purpose !== 'sign-in') return;
  checkSecrecy();
  approve(event.address, user);
};
await setUp('other-account', { onEvent: signInAs(other) });
const tailscale = () => JSON.parse(root('tailscale', 'status', '--json'));
assert.equal(tailscale().BackendState, 'NeedsLogin', "this run's own sign-in is undone");
assert.ok(config() === configBefore, 'setup changed the configuration');
noAddressLeft();

say('Cancel during the sign-in leaves no link behind');
const cancelSignIn = new AbortController();
await setUp('canceled', {
  signal: cancelSignIn.signal, onEvent: (event) => { if (event.kind === 'open') cancelSignIn.abort(); },
});
await jobEnds();
noAddressLeft();

say('A server that is already signed in stays as it is');
const signInHere = (user) =>
  signIn(user, 'sudo', ['tailscale', 'up', '--force-reauth']);
signInHere(other);
await setUp('other-account');
assert.equal(tailscale().BackendState, 'Running');
root('tailscale', 'down');
await setUp('other-account');
assert.equal(tailscale().BackendState, 'Stopped', 'a server that was off is off again, and still signed in');
root('tailscale', 'logout');
signInHere(pat);
root('tailscale', 'serve', '--bg', '--tcp=443', 'tcp://127.0.0.1:9999');
const serveBefore = root('tailscale', 'serve', 'status', '--json');
await setUp('serve-in-use');
assert.equal(root('tailscale', 'serve', 'status', '--json'), serveBefore);
assert.ok(config() === configBefore, 'setup changed the configuration');
root('tailscale', 'serve', 'reset');
root('tailscale', 'logout');

say('A Mac setup leaves a setup in a terminal alone');
const terminal = spawn('sudo', ['sh', join(desktop, '../scripts/regular_staff_server_setup.sh'), '--login-server', HEADSCALE],
  { stdio: ['ignore', 'pipe', 'inherit'] });
let typedOutput = '';
terminal.stdout.on('data', (text) => { typedOutput += text; });
const terminalEnded = new Promise((done) => terminal.on('close', done));
await until('the terminal shows the sign-in address', () => /^regular-staff-setup open sign-in /m.test(typedOutput), 120);
const terminalFiles = () => root('ls', '-i', `${RUN}/terminal`);
const filesBefore = terminalFiles();
assert.match(filesBefore, /sign-in\.log/);
await setUp('busy');
assert.equal(terminalFiles(), filesBefore);
assert.equal(terminal.exitCode, null, 'the terminal setup still runs');
root('pkill', '-TERM', '-f', '[p]anels_server_setup.sh --login-server');
await terminalEnded;
assert.ok(!succeeds('test', '-e', `${RUN}/terminal`));
assert.ok(!succeeds('pgrep', '-f', '[t]ailscale up'), 'no sign-in waits after the end');

say('The whole setup, to its end');
let noteBefore;
const { result, events } = await setUp('done', {
  onEvent: (event) => { if (event.kind === 'open') noteBefore = root('cat', NOTE); signInAs(pat)(event); },
});
assert.deepEqual(events.filter((event) => event.kind === 'step').map((event) => event.step),
  ['signing-in', 'checking', 'installing', 'tailscale', 'serve', 'signing-out']);
noAddressLeft();
assert.ok(!succeeds('test', '-e', NOTE), 'a finished setup leaves no note');
assert.equal(await loopbackAnswer(), 'agent_forbidden', 'after the sign-in, loopback is nobody');
const settings = JSON.parse(config());
assert.equal(settings.trusted_ingress_allowed_login, 'pat@example.com');
assert.equal(settings.trusted_ingress_canonical_origin, result.origin);
assert.match(root('tailscale', 'serve', 'status', '--json'), /http:\/\/127\.0\.0\.1:8767/);

say('A finished home is not changed again');
const finished = homeState();
assert.equal((await setUp('done')).result.origin, result.origin);
assert.equal((await setUp('home-exists', { timeZone: 'Europe/Paris' })).result.origin, result.origin);
const typed = spawnSync('sudo', ['sh', join(desktop, '../scripts/regular_staff_server_setup.sh')], { encoding: 'utf8' });
assert.equal(typed.status, 1);
assert.match(typed.stderr, /^Regular Staff setup refused: Regular Staff is already on this server/m);
// No note gives permission for a finished home: an old one, one for another folder, one that
// others could write, and one that fits the home and its settings, because Serve leads there.
const fitting = `${noteBefore}\nsettings=${root('sha256sum', `${HOME}/data/config.yaml`).split(' ')[0]}\n`;
for (const [text, mode, owner] of [
  [`${noteBefore}\n`, '600', 'root'], [`user=regularstaff\nfolder=${HOME}\n`, '600', 'root'],
  [fitting.replace(HOME, '/srv/other'), '600', 'root'], [fitting, '644', 'root'], [fitting, '600', 'debian'],
  [fitting, '600', 'root'],
]) {
  rootInput(text, 'tee', NOTE);
  root('chmod', mode, NOTE);
  root('chown', owner, NOTE);
  await setUp('home-exists', { timeZone: 'Europe/Paris' });
}
assert.ok(homeState() === finished, 'setup changed the finished home');

const memory = root('sh', '-c', 'cat /sys/fs/cgroup/user.slice/user-$(id -u regularstaff).slice/memory.peak /sys/fs/cgroup/user.slice/user-$(id -u regularstaff).slice/memory.current');
const [peak, now] = memory.split('\n').map((bytes) => Math.round(Number(bytes) / 1048576));
say(`Disk used at the peak of the install: ${diskBefore - leastDisk} MiB. Memory of the regularstaff user, with file cache: peak ${peak} MiB, now ${now} MiB.`);
writeFileSync(join(evidence, 'memory.txt'), root('sh', '-c',
  'ps -u regularstaff -o rss,args --sort=-rss | cut -c1-150; grep -E "^(anon|file) " /sys/fs/cgroup/user.slice/user-$(id -u regularstaff).slice/memory.stat; free -m'));
// The password in no log, and in none of the places where the setup writes.
assert.ok(!root('journalctl', '--no-pager', '--output=cat').includes(PASSWORD));
const holders = rootInput(PASSWORD, 'sh', '-c',
  `grep -rlF -f - /run/regular-staff-setup /var/lib/regular-staff-setup /var/log /tmp /home/debian ${HOME}/logs 2>/dev/null || true`);
assert.equal(holders.trim(), '');
say('Everything passed.');
process.exit(0);
