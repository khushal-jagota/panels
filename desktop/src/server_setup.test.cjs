// The server's side of a setup is an SSH server and the lines of scripts/regular_staff_server_setup.sh.
// The SSH server here is the one that ssh2 includes. There a stub answers in place of the script.
// One test runs the script itself, with stand-ins for the system, as far as the installer. The workflow "First server and machine installation" runs the real one.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync, createHash } = require('node:crypto');
const { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const net = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');
const { Server, utils } = require('ssh2');

const build = process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD;
const { readSetupLine, safeTailscalePage } = require(join(build, 'server_setup_lines.js'));
const { SERVER_SETUP_SENTENCES } = require(join(build, 'server_setup_results.js'));
const { ServerSetupRun } = require(join(build, 'server_setup_run.js'));
const { NewServerWatch, terminalCommand } = require(join(build, 'server_setup_terminal.js'));
const { setUpServer } = require(join(build, 'server_setup.js'));
const script = readFileSync(join(__dirname, '../../scripts/regular_staff_server_setup.sh'), 'utf8');

const PASSWORD = 'fictional-password';
const ORIGIN = 'https://server.fictional.ts.net';
const folder = mkdtempSync(join(tmpdir(), 'regular-staff-server-setup-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const hostKey = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;
const publicPart = (key) => utils.parseKey(key).getPublicSSH();
const fingerprint = (key) =>
  `SHA256:${createHash('sha256').update(publicPart(key)).digest('base64').replace(/=+$/, '')}`;
const [firstKey, secondKey, thirdKey] = [hostKey(), hostKey(), hostKey()];

// Stands in for this Mac's Tailscale: one person, whose other device is the server.
const tailscale = join(folder, 'tailscale');
writeFileSync(tailscale, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify({
  BackendState: 'Running',
  Self: { DNSName: 'mac.fictional.ts.net.', UserID: 1 },
  Peer: {
    a: { DNSName: 'server.fictional.ts.net.', UserID: 1 },
    b: { DNSName: 'shared.other.ts.net.', UserID: 2 },
  },
  User: { 1: { LoginName: 'pat@example.com' } },
  CurrentTailnet: { MagicDNSSuffix: 'fictional.ts.net' },
})}\nEOF\n`);
chmodSync(tailscale, 0o700);

/** One SSH server on a free port. `authenticate` and `setup` say how it behaves. */
async function server(t, { key = firstKey, authenticate, setup, uid = 0, stopped = '' }) {
  const seen = { names: [], passwords: 0, commands: [], inputs: [] };
  const sockets = new Set();
  const make = (hostKeyNow) =>
    new Server({ hostKeys: [hostKeyNow].flat() }, (client) => {
      sockets.add(client._sock);
      client.on('error', () => {});
      client.on('authentication', (attempt) => {
        if (attempt.method === 'none') seen.names.push(attempt.username);
        if (attempt.method === 'password') seen.passwords += 1;
        authenticate(attempt, client, seen);
      });
      client.on('session', (accept) =>
        accept().on('exec', (acceptExec, _reject, { command }) => {
          const channel = acceptExec();
          const at = seen.commands.push(command) - 1;
          seen.inputs[at] = '';
          channel.on('data', (data) => (seen.inputs[at] += data));
          channel.on('error', () => {});
          const finish = (code) => { channel.exit(code); channel.end(); };
          if (command.includes('mktemp')) {
            channel.write(`welcome\nregular-staff-upload ${uid} /tmp/f\n`);
            finish(0);
          } else if (command === 'id -u') {
            channel.write(`${uid}\n`);
            finish(0);
          } else if (command.includes('systemctl stop')) {
            channel.once('end', () => { channel.write(stopped); finish(0); });
          }
          else setup?.(channel, finish, client);
        }),
      );
    });
  let listening = make(key);
  await new Promise((done) => listening.listen(0, '127.0.0.1', done));
  const { port } = listening.address();
  const shut = () => new Promise((done) => {
    for (const socket of sockets) socket.destroy();
    listening.close(done);
  });
  t.after(shut);
  return {
    port,
    seen,
    async changeKey(next) {
      await shut();
      listening = make(next);
      await new Promise((done) => listening.listen(port, '127.0.0.1', done));
    },
  };
}

let lists = 0;
const freshFile = () => join(folder, `servers-${(lists += 1)}.json`);
async function setUp(port, more = {}, signal) {
  const events = [];
  const request = Object.defineProperties({
    host: '127.0.0.1', port, password: PASSWORD, script: 'echo never run', tailscaleCommand: [tailscale],
    serversFile: freshFile(), knownHostsFile: join(folder, 'absent'),
  }, Object.getOwnPropertyDescriptors(more));
  const result = await setUpServer(request, (event) => { events.push(event); more.onEvent?.(event); }, signal);
  // Every result has a sentence, and no result, event or file carries the password.
  assert.ok(result.sentence);
  assert.ok(!JSON.stringify([result, events]).includes(PASSWORD));
  if (existsSync(request.serversFile)) assert.ok(!readFileSync(request.serversFile, 'utf8').includes(PASSWORD));
  return { result, events, request };
}
const keepEnvironment = () => {
  const before = { HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK };
  return () => {
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
};
const takesPassword = (attempt) =>
  attempt.method === 'password' && attempt.password === PASSWORD ? attempt.accept() : attempt.reject(['password']);
const succeeds = (channel, finish) => { channel.write(`regular-staff-setup done ${ORIGIN}\n`); finish(0); };

test('the app understands every line and every refusal of the setup script', () => {
  const steps = [...script.matchAll(/^.*\breport step (\S+)$/gm)].map((match) => match[1]);
  const addresses = [...script.matchAll(/^\s*wait_for_address (\S+) /gm)].map((match) => match[1]);
  assert.deepEqual(steps, ['checking', 'installing', 'tailscale', 'serve']);
  assert.deepEqual([...new Set(addresses)], ['sign-in', 'https']);
  assert.match(script, /report open "\$1" "\$address"/);
  assert.match(script, /echo "open \$1 \$address"/);
  assert.match(script, /(report|leave_result) done "\$origin"/);
  assert.match(script, /report home "\$\{account#ok \}"/);
  for (const step of steps)
    assert.deepEqual(readSetupLine(`regular-staff-setup step ${step}`), { kind: 'step', step });
  for (const purpose of addresses)
    assert.deepEqual(readSetupLine(`regular-staff-setup open ${purpose} https://login.example/a/1`), {
      kind: 'open', purpose, address: 'https://login.example/a/1',
    });
  for (const kind of ['home', 'done'])
    assert.deepEqual(readSetupLine(`regular-staff-setup ${kind} ${ORIGIN}`), { kind, origin: ORIGIN });
  assert.deepEqual(readSetupLine('Make the panels user.'), { kind: 'output', line: 'Make the panels user.' });
  const refusals = [...script.matchAll(/(?:\bfail|leave_result refused|install_packages) ([a-z][a-z-]+) "/g)].map((match) => match[1]);
  assert.ok(refusals.length > 20);
  for (const name of refusals) {
    assert.ok(Object.hasOwn(SERVER_SETUP_SENTENCES, name), name);
    assert.deepEqual(readSetupLine(`regular-staff-setup refused ${name} In words.`), {
      kind: 'refused', name, sentence: 'In words.',
    });
  }
});

// Risk: a new try refuses a home that broke off for good, or takes a ready home for one. A power loss just
// after the installer took its mark away leaves a home that only the note of the setup can name.
test('a new try hands a home that broke off to the installer, and leaves each other home alone', { skip: process.platform !== 'linux' }, (t) => {
  const place = mkdtempSync(join(folder, 'script-'));
  const [bin, home] = [join(place, 'bin'), join(place, 'home')];
  for (const path of [bin, home, join(place, 'run'), join(place, 'systemd')]) mkdirSync(path);
  // The installer stand-in keeps its words and refuses, so the script ends there.
  writeFileSync(join(place, 'installer.py'), 'import sys\nprint("INSTALLER", *sys.argv[1:])\nsys.exit(1)\n');
  const [crontab, protections] = [join(place, 'crontab'), join(place, 'protections')];
  const commands = {
    getconf: 'echo glibc 2.39',
    crontab: `echo "$*" >>'${crontab}'`,
    uname: 'case "$1" in -s) echo Linux ;; *) echo x86_64 ;; esac',
    id: 'echo 0', loginctl: '', flock: '',
    systemctl: `case "$*" in '--user is-active --quiet com.regularstaff.home.service') test -f '${place}/active' ;; esac`,
    tailscale: `case "$1" in serve) echo '{}' ;; *) exit 1 ;; esac`,
    // Only the wait of the note is real.
    sleep: '[ "$1" != 0.2 ] || exec /usr/bin/sleep 0.2',
    getent: `[ "$2" != panels ] || [ -d "${home}/.local/share/panels-home" ] || exit 2
[ "$2" != regularstaff ] || [ ! -d "${home}/.local/share/panels-home" ] || exit 2
echo "$2:x:1:1::${home}:/bin/sh"`,
    setpriv: 'while [ "$1" != env ]; do shift; done; exec "$@"',
    df: 'echo Avail; echo 99999', awk: 'echo 9999', git: '',
    // The note belongs to root.
    stat: `case "$2" in '%u %a') echo "0 $(/usr/bin/stat -c %a "$3")" ;; *) exec /usr/bin/stat "$@" ;; esac`,
    curl: `while [ "$1" != --output ]; do shift; done
case "$3" in
  */regular_staff_keep_running.sh) echo 'echo "$*" >>"${protections}"' >"$2" ;;
  */regular_staff_install.py) cp '${join(place, 'installer.py')}' "$2" ;;
  *) exit 1 ;;
esac`,
  };
  for (const [name, text] of Object.entries(commands))
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  const replaced = [
    ['/run/systemd/system', join(place, 'systemd')],
    ['RUN=/run/regular-staff-setup', `RUN=${join(place, 'run/setup')}`],
    ['NOTE_FOLDER=/var/lib/regular-staff-setup', `NOTE_FOLDER=${join(place, 'note')}`],
    ['PATH=/usr/local/bin:/usr/bin:/bin LANG', `PATH=${bin}:/usr/local/bin:/usr/bin:/bin LANG`],
    ['HOME_PORT=8767', 'HOME_PORT=0'],
    // Simulate power loss at the handoff without sending a signal to a parent process.
    ['    note_new_home\n    installing=', '    trap - EXIT\n    exit 137\n    installing='],
  ];
  const text = replaced.reduce((all, [from, to]) => {
    assert.ok(all.includes(from), from);
    return all.replaceAll(from, to);
  }, script);
  const root = join(home, '.local/share/regular-staff-home');
  const tryAgain = (...files) => {
    rmSync(root, { recursive: true, force: true });
    for (const file of files) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), '{}');
    }
    return run();
  };
  const run = () => {
    const ran = spawnSync('/bin/sh', ['-s'], { input: text, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` } });
    return ran.stdout + ran.stderr;
  };
  const refuses = (name, stand_in, words) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${stand_in}\n`, { mode: 0o755 });
    assert.match(run(), words);
    assert.ok(!existsSync(protections), 'a refusal comes before the first change');
    if (commands[name]) writeFileSync(join(bin, name), `#!/bin/sh\n${commands[name]}\n`, { mode: 0o755 });
    else rmSync(join(bin, name));
  };
  const minimum = readFileSync(join(__dirname, '../../server/environments/updates/logic/runtime_contract.ts'), 'utf8')
    .match(/MINIMUM_GLIBC = '([\d.]+)'/)[1];
  refuses('getconf', 'echo glibc 2.9', new RegExp(`too old: glibc 2\\.9\\. Regular Staff needs glibc ${minimum} or newer`));
  refuses('getconf', 'exit 1', /does not have the C library/);
  refuses('python3', 'exit 1', /python3 of this server is too old/);
  const install = `INSTALLER home --root ${root} --service com.regularstaff.home`;
  assert.ok(tryAgain().includes(install + '\n'));
  assert.equal(readFileSync(protections, 'utf8'), '--no-packages regularstaff\n');
  const removes = install + ' --remove-unfinished';
  assert.ok(tryAgain('installation-unfinished.json', 'data/config.yaml').includes(removes));
  // A power loss can come before the mark is complete, or before it is there.
  assert.ok(tryAgain('installation-unfinished.json.new').includes(removes));
  rmSync(join(root, 'installation-unfinished.json.new'));
  assert.ok(run().includes(removes));
  const ready = tryAgain('data/planner.db', 'data/config.yaml');
  assert.match(ready, /already on this server, in .*regular-staff-home\. Nothing was changed/);
  assert.doesNotMatch(ready, /INSTALLER/);
  assert.ok(!existsSync(crontab), 'no step before the installer writes a crontab');

  const old = join(home, '.local/share/panels-home');
  renameSync(root, old);
  assert.match(run(), /already on this server, in .*panels-home\. Nothing was changed/);
  for (const mark of ['installation-unfinished.json', 'installation-unfinished.json.new']) {
    rmSync(old, { recursive: true });
    mkdirSync(old);
    writeFileSync(join(old, mark), '{}');
    assert.ok(run().includes(`INSTALLER home --root ${old} --service com.panels.home --remove-unfinished`));
    assert.ok(readFileSync(protections, 'utf8').endsWith('--no-packages panels\n'));
  }
  rmSync(old, { recursive: true });

  // The power goes after the installer took its mark away, and before the setup has the home's name.
  rmSync(root, { recursive: true, force: true });
  const control = join(root, 'app/server/installation/home_control.ts');
  const answers = join(place, 'home-answers');
  writeFileSync(join(place, 'installer.py'), `import pathlib, time
root = pathlib.Path(${JSON.stringify(root)})
def file(name, text, mode=0o644):
    (root / name).parent.mkdir(parents=True, exist_ok=True)
    (root / name).write_text(text)
    (root / name).chmod(mode)
file("installation-unfinished.json", "{}")
file("data/config.yaml", "{}")
file("data/planner.db", "")
file("app/server/installation/home_control.ts", "finish_setup")
file("app/node/bin/node", "#!/bin/sh\\ncat >>'${answers}.asked'\\ncat '${answers}'\\n", 0o755)
time.sleep(3)
(root / "installation-unfinished.json").unlink()
`);
  run();
  assert.ok(existsSync(control) && !existsSync(join(root, 'installation-unfinished.json')));
  const again = (answer) => {
    writeFileSync(answers, answer);
    return run();
  };
  const goesOn = /Continue a setup that did not finish[^]*Regular Staff is already installed in /;
  assert.match(again('{"answer":"on","address":"http://127.0.0.1:0"}\n'), goesOn);
  assert.deepEqual(JSON.parse(readFileSync(`${answers}.asked`, 'utf8')), { command: 'finish_setup', root, port: 0 });
  writeFileSync(join(place, 'active'), '');
  rmSync(`${answers}.asked`);
  assert.match(again('{"answer":"on","address":"http://127.0.0.1:0"}\n'), goesOn);
  assert.deepEqual(JSON.parse(readFileSync(`${answers}.asked`, 'utf8')), { command: 'turn_on', root, port: 0 });
  assert.match(again('{"answer":"refused","reason":"A person turned it off."}\n'), /setup refused: A person turned it off\./);
  assert.match(again(''), /setup refused: .* did not answer/);
  // A person changed the settings, or put another folder in its place.
  writeFileSync(join(root, 'data/config.yaml'), '{"changed":1}');
  assert.match(run(), /already on this server, in .*regular-staff-home\. Nothing was changed/);
  writeFileSync(join(root, 'data/config.yaml'), '{}');
  renameSync(root, `${root}.moved`);
  cpSync(`${root}.moved`, root, { recursive: true });
  assert.match(run(), /already on this server, in .*regular-staff-home\. Nothing was changed/);
});

test('a first server is remembered before the password goes out, and split lines arrive whole', async (t) => {
  const serversFile = freshFile();
  let savedInTime;
  const { port, seen } = await server(t, {
    uid: 1000,
    authenticate: (attempt) => {
      if (attempt.method === 'password') savedInTime = existsSync(serversFile);
      takesPassword(attempt);
    },
    setup: (channel, finish) => {
      const bytes = Buffer.from(
        'Größe ✓\nregular-staff-setup open sign-in https://login.tailscale.com/a/1\nregular-staff-setup done ' + ORIGIN,
      );
      const next = (at) => {
        if (at >= bytes.length) return finish(0);
        channel.write(bytes.subarray(at, at + 5));
        setImmediate(next, at + 5);
      };
      // Like sudo, go on only after the password.
      channel.once('data', () => next(0));
    },
  });
  const { result, events } = await setUp(port, { serversFile, timeZone: 'Europe/Berlin' });
  assert.equal(result.name, 'done');
  assert.equal(result.origin, ORIGIN);
  assert.equal(savedInTime, true);
  assert.deepEqual(events.filter((event) => event.kind !== 'step'), [
    { kind: 'output', line: 'Größe ✓' },
    { kind: 'open', purpose: 'sign-in', address: 'https://login.tailscale.com/a/1' },
  ]);
  // The password goes to sudo on stdin. No command carries it.
  assert.ok(!seen.commands.join('\n').includes(PASSWORD));
  assert.equal(seen.inputs.at(-1), `${PASSWORD}\n`);
  assert.match(seen.commands[1], /sudo -S -p '' sh '\/tmp\/f' --detach '--owner-login' 'pat@example.com' '--tailnet' 'fictional.ts.net' '--time-zone' 'Europe\/Berlin'/);
});

test('a changed key never gets the password until the person accepts exactly that key', async (t) => {
  const { port, seen, changeKey } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const serversFile = freshFile();
  assert.equal((await setUp(port, { serversFile })).result.name, 'done');

  await changeKey(secondKey);
  seen.names.length = seen.passwords = 0;
  const { result } = await setUp(port, { serversFile });
  assert.equal(result.name, 'changed-key');
  assert.deepEqual(result.key, { address: `[127.0.0.1]:${port}`, fingerprint: fingerprint(secondKey) });

  // A third key between the question and the answer, and an answer about another address.
  await changeKey(thirdKey);
  const third = (await setUp(port, { serversFile, acceptedKey: result.key })).result;
  assert.equal(third.name, 'changed-key');
  assert.equal(third.key.fingerprint, fingerprint(thirdKey));
  const elsewhere = { ...third.key, address: 'other.example' };
  assert.equal((await setUp(port, { serversFile, acceptedKey: elsewhere })).result.name, 'changed-key');
  assert.deepEqual(seen.names, []);
  assert.equal(seen.passwords, 0);

  assert.equal((await setUp(port, { serversFile, acceptedKey: third.key })).result.name, 'done');
  assert.equal((await setUp(port, { serversFile })).result.name, 'done');
});

test("the Mac's known_hosts decides about a server that the app does not know, and stays unchanged", async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const known = (key, marker = '') =>
    `# a comment\n${marker}[127.0.0.1]:${port} ssh-rsa ${publicPart(key).toString('base64')} pat@mac\n`;
  const knownHostsFile = join(folder, 'known_hosts');
  const attempt = async (text, more) => {
    writeFileSync(knownHostsFile, text);
    const { result } = await setUp(port, { knownHostsFile, ...more });
    assert.equal(readFileSync(knownHostsFile, 'utf8'), text);
    return result;
  };
  const changed = await attempt(known(secondKey));
  assert.equal(changed.name, 'changed-key');
  assert.equal((await attempt(known(firstKey, '@revoked '))).name, 'changed-key');
  assert.equal(seen.passwords, 0);
  assert.equal((await attempt(known(firstKey))).name, 'done');
  // The accepted key wins over the old line, also on the next try.
  const serversFile = freshFile();
  assert.equal((await attempt(known(secondKey), { serversFile, acceptedKey: changed.key })).name, 'done');
  assert.equal((await attempt(known(secondKey), { serversFile })).name, 'done');
});

test('a list of keys that cannot be read or saved stops the setup without the password', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const damaged = freshFile();
  writeFileSync(damaged, '{');
  assert.equal((await setUp(port, { serversFile: damaged })).result.name, 'stopped');
  assert.equal((await setUp(port, { serversFile: join(tailscale, 'keys.json') })).result.name, 'stopped');
  assert.equal(seen.passwords, 0);
});

test('a wrong password goes out once for each name, and then has its own result', async (t) => {
  const { port, seen } = await server(t, {
    authenticate: (attempt) => attempt.reject(['publickey', 'password', 'keyboard-interactive']),
  });
  assert.equal((await setUp(port)).result.name, 'wrong-password');
  assert.deepEqual(seen.names, ['root', 'ubuntu', 'debian']);
  assert.equal(seen.passwords, 3);
});

test('the second name can sign in, and a server that then blocks this Mac means a wrong password', async (t) => {
  const second = await server(t, {
    authenticate: (attempt) => (attempt.username === 'ubuntu' ? takesPassword(attempt) : attempt.reject(['password'])),
    setup: succeeds,
  });
  assert.equal((await setUp(second.port)).result.name, 'done');
  assert.deepEqual(second.seen.names, ['root', 'ubuntu']);
  const blocks = await server(t, {
    authenticate: (attempt, client) =>
      attempt.username === 'root' ? attempt.reject(['password']) : client._sock.destroy(),
  });
  assert.equal((await setUp(blocks.port)).result.name, 'wrong-password');
});

test('a server without password sign-in ends at the first name', async (t) => {
  const { port, seen } = await server(t, { authenticate: (attempt) => attempt.reject(['publickey']) });
  assert.equal((await setUp(port)).result.name, 'no-password-sign-in');
  assert.deepEqual(seen.names, ['root']);
});

test('only one hidden password prompt gets an answer', async (t) => {
  const ask = async (rounds) => {
    const answers = [];
    const { port } = await server(t, {
      authenticate: (attempt) => {
        if (attempt.method !== 'keyboard-interactive') return attempt.reject(['keyboard-interactive']);
        const next = (round) =>
          round === rounds.length
            ? attempt.accept()
            : attempt.prompt(rounds[round], (given) => { answers.push(...given); next(round + 1); });
        next(0);
      },
      setup: succeeds,
    });
    return { name: (await setUp(port)).result.name, answers };
  };
  const hidden = (prompt) => ({ prompt, echo: false });
  assert.deepEqual(await ask([[hidden('Password: ')]]), { name: 'done', answers: [PASSWORD] });
  for (const prompts of [
    [{ prompt: 'Password: ', echo: true }],
    [hidden('Verification code: ')],
    [hidden('One-time password (OATH) for `root\': ')],
    [hidden('Password: '), hidden('Token: ')],
  ])
    assert.deepEqual(await ask([prompts]), { name: 'no-password-sign-in', answers: [] });
  assert.deepEqual(await ask([[hidden('Password: ')], [hidden('Verification code: ')]]), {
    name: 'no-password-sign-in', answers: [PASSWORD],
  });
  assert.deepEqual(await ask([[hidden('Password: ')], [hidden('New password: ')]]), {
    name: 'password-expired', answers: [PASSWORD],
  });
});

test('a second factor and a password that must change have their own results', async (t) => {
  const partial = await server(t, {
    authenticate: (attempt) =>
      attempt.method === 'password' ? attempt.reject(['keyboard-interactive'], true) : attempt.reject(['password']),
  });
  assert.equal((await setUp(partial.port)).result.name, 'no-password-sign-in');
  const expired = await server(t, {
    authenticate: (attempt) =>
      attempt.method === 'password' ? attempt.requestChange('Change it', () => {}) : attempt.reject(['password']),
  });
  assert.equal((await setUp(expired.port)).result.name, 'password-expired');
});

test('sign-in ends when the server closes early, reports two errors, or never answers', async (t) => {
  const closes = await server(t, { authenticate: (_attempt, client) => client._sock.end() });
  assert.equal((await setUp(closes.port)).result.name, 'connection-lost');
  // Before this test's fix, the second error had no listener and ended the process.
  const twice = await server(t, {
    authenticate: (_attempt, client) => {
      client._protocol.disconnect(2);
      setTimeout(() => client._sock.resetAndDestroy(), 5);
    },
  });
  assert.equal((await setUp(twice.port)).result.name, 'connection-lost');
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await setUp(1)).result.name, 'unreachable');
});

test('sign-in ends when a server accepts the connection and then stays silent', async (t) => {
  const silent = net.createServer((socket) => { t.after(() => socket.destroy()); arrived(); });
  let arrived;
  const connected = new Promise((done) => (arrived = done));
  await new Promise((done) => silent.listen(0, '127.0.0.1', done));
  t.after(() => silent.close());
  // The real limit is 30 seconds, so the clock moves instead of the test.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ended = setUp(silent.address().port);
  await connected;
  t.mock.timers.tick(30_000);
  assert.equal((await ended).result.name, 'unreachable');
});

test('a lost connection, a refusal and a failure of sudo are different results', async (t) => {
  const outcome = async (setup, uid) => {
    const { port } = await server(t, { authenticate: takesPassword, setup, uid });
    return (await setUp(port)).result;
  };
  assert.equal((await outcome((_channel, _finish, client) => client._sock.destroy())).name, 'connection-lost');
  const old = 'This server runs Ubuntu 22.04. Regular Staff needs Debian 13 or Ubuntu 24.04.';
  const unsupported = await outcome((channel, finish) => {
    channel.write(`regular-staff-setup refused unsupported ${old}\n`);
    finish(1);
  });
  assert.deepEqual([unsupported.name, unsupported.sentence], ['unsupported', old]);
  const sudo = await outcome((channel, finish) => {
    channel.stderr.write('ubuntu is not in the sudoers file.\n');
    finish(1);
  }, 1000);
  assert.equal(sudo.name, 'not-an-administrator');
  const home = (origin) => outcome((channel, finish) => {
    channel.write(`regular-staff-setup home ${origin}\nregular-staff-setup refused home-exists There.\n`);
    finish(1);
  });
  assert.equal((await home(ORIGIN)).origin, ORIGIN);
  const foreign = await home('https://evil.example');
  assert.deepEqual([foreign.name, foreign.origin], ['home-exists', undefined]);
});

test('an unsafe address never reaches the screen and stops the work on the server', async (t) => {
  for (const address of [
    'http://login.tailscale.com/a/1', 'https://evil.example/a/1', 'https://login.tailscale.com@evil.example/',
    'https://login.tailscale.com.evil.example/', 'https://login.tailscale.com:8443/', 'javascript:alert(1)', 'nonsense',
  ])
    assert.equal(safeTailscalePage(address), undefined, address);
  assert.equal(safeTailscalePage('https://login.tailscale.com/a/1'), 'https://login.tailscale.com/a/1');
  assert.equal(safeTailscalePage('https://login.tailscale.com/a/1', 'https://head.example'), undefined);
  assert.equal(safeTailscalePage('https://head.example/register/1', 'https://head.example'), 'https://head.example/register/1');

  const { port, seen } = await server(t, {
    authenticate: takesPassword,
    setup: (channel) => channel.write('regular-staff-setup open sign-in https://evil.example/a/1\n'),
  });
  const { result, events } = await setUp(port);
  assert.equal(result.name, 'unsafe-address');
  assert.ok(!events.some((event) => event.kind === 'open'));
  assert.match(seen.commands.at(-1), /systemctl stop/);
});

test('cancel ends each step, and also stops the work on the server', async (t) => {
  const cancelAt = async (authenticate, setup) => {
    const cancel = new AbortController();
    const { port, seen } = await server(t, {
      authenticate: (attempt) => authenticate(attempt, cancel),
      setup: (channel) => setup(channel, cancel),
    });
    return { name: (await setUp(port, {}, cancel.signal)).result.name, seen };
  };
  assert.equal((await setUp(1, {}, AbortSignal.abort())).result.name, 'canceled');
  const signingIn = await cancelAt((_attempt, cancel) => cancel.abort());
  assert.equal(signingIn.name, 'canceled');
  assert.deepEqual(signingIn.seen.commands, []);
  const running = await cancelAt(takesPassword, (channel, cancel) => {
    channel.write('regular-staff-setup step installing\n');
    setTimeout(() => cancel.abort(), 20);
  });
  assert.equal(running.name, 'canceled');
  assert.match(running.seen.commands.at(-1), /start\.lock[^]*systemctl stop --no-block regular-staff-setup\.service/);
});

test('a cancel that cannot reach the server says that the work may go on', async (t) => {
  const cancel = new AbortController();
  const { port } = await server(t, {
    authenticate: takesPassword,
    setup: (_channel, _finish, client) => { cancel.abort(); client._sock.destroy(); },
  });
  assert.equal((await setUp(port, {}, cancel.signal)).result.name, 'still-running');
});

test('no password goes out while this Mac has no Tailscale', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  assert.equal((await setUp(port, { tailscaleCommand: ['/bin/false'] })).result.name, 'no-tailscale');
  assert.deepEqual(seen.names, []);
});

test("without a password, the Mac's own key signs in, or has its own refusal", async (t) => {
  t.after(keepEnvironment());
  delete process.env.SSH_AUTH_SOCK;
  process.env.HOME = folder;
  mkdirSync(join(folder, '.ssh'), { recursive: true });
  writeFileSync(join(folder, '.ssh/id_rsa'), secondKey, { mode: 0o600 });
  let accepted = publicPart(secondKey);
  const { port, seen } = await server(t, {
    authenticate: (attempt) =>
      attempt.method === 'publickey' && attempt.username === 'ubuntu' && attempt.key.data.equals(accepted)
        ? attempt.accept()
        : attempt.reject(['publickey']),
    setup: succeeds,
  });
  assert.equal((await setUp(port, { password: undefined })).result.name, 'done');
  assert.deepEqual(seen.names, ['root', 'ubuntu']);
  accepted = publicPart(thirdKey);
  assert.equal((await setUp(port, { password: undefined })).result.name, 'key-refused');
});

/** A request that cancels while its script goes to the server. */
const cancelsInUpload = (more = {}) => {
  const cancel = new AbortController();
  return [{ ...more, get script() { cancel.abort(); return 'echo never run'; } }, cancel.signal];
};

test('a cancel during the upload stops the job that an earlier try left behind, and no other job', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, uid: 1000 });
  const [more, signal] = cancelsInUpload({ timeZone: "Europe/O'Brien" });
  assert.equal((await setUp(port, more, signal)).result.name, 'canceled');
  const stop = seen.commands.at(-1);
  assert.match(stop, /systemctl stop --no-block/);
  // The job belongs to this request only if it has the same options.
  assert.match(stop, /options/);
  for (const option of ['--owner-login', 'pat@example.com', '--tailnet', 'fictional.ts.net', '--time-zone'])
    assert.ok(stop.includes(option), option);
  assert.equal(seen.inputs.at(-1), `${PASSWORD}\n`);
});

test('a cancel before the sign-in says that the work may go on after a lost connection', async (t) => {
  let setup = (_channel, _finish, client) => client._sock.destroy();
  const { port } = await server(t, { authenticate: takesPassword, setup: (...all) => setup(...all) });
  const serversFile = freshFile();
  const cancelEarly = async () => (await setUp(port, { serversFile }, AbortSignal.abort())).result.name;
  assert.equal(await cancelEarly(), 'canceled');
  assert.equal((await setUp(port, { serversFile })).result.name, 'connection-lost');
  assert.equal(await cancelEarly(), 'still-running');
  setup = succeeds;
  assert.equal((await setUp(port, { serversFile })).result.name, 'done');
  assert.equal(await cancelEarly(), 'canceled');
  // No job works longer than its own limit, so an old memory of one says nothing.
  setup = (_channel, _finish, client) => client._sock.destroy();
  assert.equal((await setUp(port, { serversFile })).result.name, 'connection-lost');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 60 * 60_000 });
  assert.equal(await cancelEarly(), 'canceled');
});

test('a cancel does not deny an earlier job of this Mac that still works with other options', async (t) => {
  const { port } = await server(t, {
    authenticate: takesPassword, stopped: 'other\n', setup: (_channel, _finish, client) => client._sock.destroy(),
  });
  const serversFile = freshFile();
  const cancel = async () => (await setUp(port, ...cancelsInUpload({ serversFile }))).result.name;
  assert.equal(await cancel(), 'canceled', "somebody else's job");
  assert.equal((await setUp(port, { serversFile, timeZone: 'Europe/Paris' })).result.name, 'connection-lost');
  assert.equal(await cancel(), 'still-running');
  assert.equal(await cancel(), 'still-running');
});

test('the stop reports a home that became ready, and never one that is gone', async (t) => {
  // The stop itself runs here, in a folder of its own and with a stand-in for each system command.
  const { port, seen } = await server(t, { authenticate: takesPassword });
  await setUp(port, ...cancelsInUpload());
  const place = mkdtempSync(join(folder, 'stop-'));
  const [run, bin, home] = ['run', 'bin', 'home'].map((name) => join(place, name));
  for (const path of [run, bin, join(home, '.local/share/panels-home')]) mkdirSync(path, { recursive: true });
  const stand = (name, text) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o700 });
  stand('flock', 'exit 0');
  stand('sleep', 'exit 0');
  mkdirSync(join(home,'.local/share/panels-home/data'));
  writeFileSync(join(home,'.local/share/panels-home/data/planner.db'),'');
  stand('getent', `[ "$2" = panels ] && echo "panels:x:1:1::${home}:/bin/sh"`);
  stand('systemctl', `case "$1" in show) cat ${place}/state ;; stop) . ${place}/on-stop ;; esac`);
  const command = seen.commands.at(-1).replace('/run/regular-staff-setup', run);
  assert.ok(command.includes(`cd ${run} `) && !command.includes('/run/regular-staff-setup'));
  const options = ['--owner-login', 'pat@example.com', '--tailnet', 'fictional.ts.net'].join('\n');
  const done = `regular-staff-setup done ${ORIGIN}\n`;
  const stop = ({ state, onStop = 'exit 9', result = '', saved = options }) => {
    writeFileSync(join(place, 'state'), `${state}\n`);
    writeFileSync(join(place, 'on-stop'), `${onStop}\n`);
    writeFileSync(join(run, 'options'), `${saved}\n`);
    writeFileSync(join(run, 'result'), result);
    const { status, stdout } = spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    return [status, stdout];
  };
  const ends = `echo inactive >${place}/state; printf '${done.trim()}\\n' >${run}/result`;
  assert.deepEqual(stop({ state: 'active', onStop: ends }), [0, done], 'it reported a ready home at its end');
  assert.deepEqual(stop({ state: 'active', onStop: `${ends}; exit 5` }), [0, done], 'it ended just before the stop');
  assert.equal(stop({ state: 'active', onStop: 'exit 1' })[0], 1, 'the stop failed');
  assert.deepEqual(stop({ state: 'active', saved: 'another' }), [0, 'other\n']);
  assert.deepEqual(stop({ state: 'inactive', saved: 'another', result: done }), [0, ''], 'the other job ended');
  assert.deepEqual(stop({ state: 'inactive', result: done }), [0, done]);
  rmSync(join(home, '.local'), { recursive: true });
  assert.deepEqual(stop({ state: 'inactive', result: done }), [0, ''], 'the home is gone');
  stand('getent', `[ "$2" = regularstaff ] && echo "regularstaff:x:1:1::${home}:/bin/sh"`);
  mkdirSync(join(home,'.local/share/regular-staff-home/data'),{recursive:true});
  writeFileSync(join(home,'.local/share/regular-staff-home/data/planner.db'),'');
  assert.deepEqual(stop({ state: 'inactive', result: done }), [0, done]);
});

test('a key file that cannot be read has a result, also when the server refuses the connection', async (t) => {
  t.after(keepEnvironment());
  process.env.HOME = mkdtempSync(join(folder, 'home-'));
  mkdirSync(join(process.env.HOME, '.ssh/id_rsa'), { recursive: true });
  assert.equal((await setUp(1, { password: undefined })).result.name, 'stopped');
  // An error that nobody listens for ends the process in this time.
  await new Promise((done) => setTimeout(done, 100));
});

test('a server that ignores the end of a connection does not keep it open', async (t) => {
  const { port } = await server(t, { authenticate: takesPassword, setup: succeeds });
  // Between the two, a relay that hears the end of the app's side and never ends its own.
  let ended;
  const appEnded = new Promise((done) => (ended = done));
  const relay = net.createServer({ allowHalfOpen: true }, (socket) => {
    const onward = net.connect(port, '127.0.0.1');
    onward.on('error', () => {});
    onward.on('data', (data) => socket.write(data));
    socket.on('data', (data) => onward.write(data));
    socket.on('end', () => ended(socket));
    t.after(() => { socket.destroy(); onward.destroy(); });
  });
  await new Promise((done) => relay.listen(0, '127.0.0.1', done));
  t.after(() => relay.close());
  assert.equal((await setUp(relay.address().port)).result.name, 'done');
  const socket = await appEnded;
  await new Promise((done) => setTimeout(done, 2_500));
  // Only a closed socket answers a write with a reset.
  const reset = new Promise((done) => { socket.once('error', () => done(true)); setTimeout(done, 1_000, false); });
  socket.write('x');
  setTimeout(() => socket.destroyed || socket.write('x'), 100);
  assert.equal(await reset, true);
});

test('a damaged connection ends the run, also if the server never closes it', async (t) => {
  const { port } = await server(t, {
    authenticate: takesPassword,
    setup: (_channel, _finish, client) => {
      client._sock.on('end', () => {});
      client._sock.allowHalfOpen = true;
      client._sock.write(Buffer.alloc(64, 1)); // Not a packet of this connection.
    },
  });
  const limit = new Promise((done) => setTimeout(done, 5_000, 'never ended').unref());
  const name = await Promise.race([setUp(port).then(({ result }) => result.name), limit]);
  assert.equal(name, 'connection-lost');
});

test('an accepted key refuses every other key, also for a server that nobody knows', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const acceptedKey = { address: `[127.0.0.1]:${port}`, fingerprint: fingerprint(secondKey) };
  const { result } = await setUp(port, { acceptedKey });
  assert.equal(result.name, 'changed-key');
  assert.equal(result.key.fingerprint, fingerprint(firstKey));
  assert.equal(seen.passwords, 0);
});

test('an indented line of known_hosts counts like any other', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const knownHostsFile = join(folder, 'known_hosts_indented');
  for (const [start, key] of [['  ', secondKey], ['\t@revoked ', firstKey]]) {
    writeFileSync(knownHostsFile, `${start}[127.0.0.1]:${port} ssh-rsa ${publicPart(key).toString('base64')}\n`);
    assert.equal((await setUp(port, { knownHostsFile })).result.name, 'changed-key');
  }
  assert.equal(seen.passwords, 0);
});

test('the server is asked first for the type of key that this Mac knows', async (t) => {
  // Without a preference, ssh2 takes the elliptic key of this server.
  const elliptic = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    privateKeyEncoding: { type: 'sec1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
  const { port } = await server(t, { key: [elliptic, firstKey], authenticate: takesPassword, setup: succeeds });
  const wanted = { address: `[127.0.0.1]:${port}`, fingerprint: 'SHA256:none' };
  assert.equal((await setUp(port, { acceptedKey: wanted })).result.key.fingerprint, fingerprint(elliptic));
  const knownHostsFile = join(folder, 'known_hosts_rsa');
  writeFileSync(knownHostsFile, `[127.0.0.1]:${port} ssh-rsa ${publicPart(firstKey).toString('base64')}\n`);
  assert.equal((await setUp(port, { knownHostsFile })).result.name, 'done');
});

test('a finished home that this Mac cannot see yet is ready, and a cancel does not deny it', async (t) => {
  const late = 'https://late.fictional.ts.net';
  const cancel = new AbortController();
  const waits = await server(t, {
    authenticate: takesPassword,
    setup: (channel, finish) => {
      channel.write(`regular-staff-setup done ${late}\n`);
      finish(0);
      setTimeout(() => cancel.abort(), 300);
    },
  });
  const { result } = await setUp(waits.port, {}, cancel.signal);
  assert.equal(result.name, 'not-visible-yet');
  assert.match(result.sentence, /ready/);
  // The job finished before the cancel reached it.
  const finished = await server(t, { authenticate: takesPassword, stopped: `regular-staff-setup done ${ORIGIN}\n` });
  const [more, signal] = cancelsInUpload();
  assert.equal((await setUp(finished.port, more, signal)).result.name, 'done');
  const foreign = await server(t, {
    authenticate: takesPassword,
    setup: (channel, finish) => { channel.write('regular-staff-setup done https://evil.example\n'); finish(0); },
  });
  assert.equal((await setUp(foreign.port)).result.name, 'unsafe-address');
});

test('no sentence sends a person of the app to a command', () => {
  const said = [...Object.values(SERVER_SETUP_SENTENCES), ...script.matchAll(/\bfail (?:[a-z][a-z-]+|"\$\w+") "(.*)"/g)].map(String);
  assert.ok(said.length > 40);
  for (const sentence of said) assert.doesNotMatch(sentence, /this command/i);
});

test('endless output reaches the screen and the result only in part', async (t) => {
  const { port } = await server(t, {
    authenticate: takesPassword,
    setup: (channel, finish) => {
      channel.write('a'.repeat(300_000) + '\nregular-staff-setup step serve\n');
      channel.stderr.write('b'.repeat(300_000));
      setTimeout(finish, 200, 1);
    },
  });
  const { result, events } = await setUp(port);
  assert.equal(result.name, 'stopped');
  assert.ok(result.detail.length <= 4_096);
  const lines = events.filter((event) => event.kind === 'output').map((event) => event.line);
  assert.ok(lines.length >= 2 && lines.every((line) => line.length <= 4_096));
  assert.ok(events.some((event) => event.step === 'serve'));
});

test('a server that stops counting keys at one name still lets the next name try', async (t) => {
  t.after(keepEnvironment());
  delete process.env.SSH_AUTH_SOCK;
  process.env.HOME = folder;
  mkdirSync(join(folder, '.ssh'), { recursive: true });
  writeFileSync(join(folder, '.ssh/id_rsa'), secondKey, { mode: 0o600 });
  // OpenSSH says "Too many authentication failures" with this reason, and closes.
  const { port, seen } = await server(t, {
    authenticate: (attempt, client) => {
      if (attempt.method !== 'publickey') return attempt.reject(['publickey']);
      if (attempt.username === 'ubuntu') return attempt.accept();
      client._protocol.disconnect(2);
      client._sock.end();
    },
    setup: succeeds,
  });
  assert.equal((await setUp(port, { password: undefined })).result.name, 'done');
  assert.deepEqual(seen.names, ['root', 'ubuntu']);
  // Before the server's key, the same number says nothing about a sign-in.
  let connections = 0;
  const early = net.createServer((socket) => {
    connections += 1;
    socket.on('error', () => {});
    const body = Buffer.concat([Buffer.from([1, 0, 0, 0, 2]), Buffer.alloc(8)]);
    const packet = Buffer.concat([Buffer.alloc(4), Buffer.from([6]), body, Buffer.alloc(6)]);
    packet.writeUInt32BE(packet.length - 4);
    socket.end(Buffer.concat([Buffer.from('SSH-2.0-early\r\n'), packet]));
  });
  await new Promise((done) => early.listen(0, '127.0.0.1', done));
  t.after(() => early.close());
  assert.equal((await setUp(early.address().port, { password: undefined })).result.name, 'unreachable');
  assert.equal(connections, 1);
});

test('the setup page sees each step and the end, opens each Tailscale page, and never gets the password back', async (t) => {
  const views = [];
  const opened = [];
  let next;
  const { port } = await server(t, { authenticate: takesPassword, setup: (...given) => next(...given) });
  const request = { port, script: 'echo never run', tailscaleCommand: [tailscale], serversFile: freshFile(), knownHostsFile: join(folder, 'absent') };
  let problem = null;
  const run = new ServerSetupRun({
    request: async () => request,
    openPage: (address) => opened.push(address),
    openHome: async (origin) => { opened.push(origin); return problem; },
    changed: (view) => { views.push(view); },
  });
  const start = () => run.start({ address: '127.0.0.1', password: PASSWORD });
  const page = 'https://login.tailscale.com/a/1';

  next = (channel, finish) => {
    channel.write(`regular-staff-setup step installing\nregular-staff-setup open sign-in ${page}\n`);
    setTimeout(() => {
      run.openPage();
      channel.write(`regular-staff-setup step serve\nregular-staff-setup done ${ORIGIN}\n`);
      finish(0);
    }, 200);
  };
  const [done, joined] = await Promise.all([start(), start()]);
  assert.equal(done, joined);
  assert.deepEqual([done.phase, done.result.name], ['ended', 'done']);
  assert.deepEqual(opened, [page, page, ORIGIN]);
  assert.deepEqual(views.filter((view) => view.page).map((view) => view.page), ['sign-in']);
  assert.ok(views.at(-1).joinsTailscale);

  // The home is ready, and the app could not open it.
  problem = 'It does not answer.';
  next = succeeds;
  const closed = (await start()).result;
  assert.deepEqual([closed.name, closed.detail], ['not-visible-yet', problem]);
  problem = null;

  // A cancel says what is left, and the next try starts again.
  next = (channel) => {
    channel.write('regular-staff-setup step installing\n');
    setTimeout(() => run.cancel(), 100);
  };
  const canceled = await start();
  assert.equal(canceled.result.name, 'canceled');
  assert.match(canceled.result.sentence, /stays on your server/);
  assert.ok(views.some((view) => view.phase === 'canceling'));
  assert.equal(run.busy, false);
  // The end waits for a page that shows it, also if the window was closed.
  assert.equal(run.view().result.name, 'canceled');
  run.cancel();
  assert.equal(run.view().phase, 'idle');
  next = succeeds;
  assert.equal((await start()).result.name, 'done');
  assert.ok(!JSON.stringify(views).includes(PASSWORD));
});

test('the terminal way names this account, and connects by itself only to a home on a new device', async () => {
  const account = { login: "o'neil@example.com", tailnet: 'fictional.ts.net', devices: ['old', 'asleep', 'empty'].map((name) => `${name}.fictional.ts.net`) };
  const command = terminalCommand(account, 'Europe/Berlin');
  // The shell must give the script exactly these words.
  const words = spawnSync('sh', ['-c', command.replace(/^.*sh -s -- /, 'printf "%s\\n" ')], { encoding: 'utf8' }).stdout;
  assert.equal(words, `--owner-login\n${account.login}\n--tailnet\nfictional.ts.net\n--time-zone\nEurope/Berlin\n`);

  let online = ['old', 'empty'];
  let homes = ['old'];
  const named = (address) => new URL(address).hostname.split('.')[0];
  const watch = new NewServerWatch({
    status: async () => ({
      BackendState: 'Running', Self: { UserID: 1 }, User: { 1: { LoginName: account.login } },
      Peer: Object.fromEntries(online.map((name) => [name, { DNSName: `${name}.fictional.ts.net.`, UserID: 1, Online: true }])),
    }),
    answers: async (address) => homes.includes(named(address)),
    owns: async (address) => named(address) !== 'foreign',
  });
  const sees = async () => {
    const { homes: found, certain } = await watch.look();
    return [found.map((home) => home.name), certain];
  };
  await watch.begin(command, { ...account });
  assert.deepEqual(await sees(), [[], false]);
  online = [...online, 'foreign'];
  homes = [...homes, 'foreign'];
  assert.deepEqual(await sees(), [[], false]);
  // A device that was there before can be an old home that restarted.
  homes = [...homes, 'empty'];
  assert.deepEqual(await sees(), [['empty'], false]);
  online = ['old', 'new'];
  homes = ['old', 'new'];
  // A later visit to the page does not make the new home an old one.
  await watch.begin(command, { ...account, devices: [...account.devices, 'new.fictional.ts.net'] });
  assert.deepEqual(await sees(), [['new'], true]);
  online = ['asleep', 'new'];
  homes = ['asleep', 'new'];
  assert.deepEqual(await sees(), [['asleep', 'new'], false]);
  // The old one woke up first. The person passes it over, and the new one still connects.
  await watch.look(['https://asleep.fictional.ts.net']);
  assert.deepEqual(await sees(), [['new'], true]);
  // The person switched this Mac to another account, where every home looks new.
  const own = account.login;
  account.login = 'other@example.com';
  assert.deepEqual(await sees(), [[], false]);
  assert.equal(await watch.begin('a command for the first account', { ...account, login: own }), false);
  account.login = own;
  assert.equal(await watch.begin(command, { ...account, devices: account.devices, tailnet: 'other.ts.net' }), true);
  assert.deepEqual(await sees(), [[], false], 'a home of another tailnet');
  // After the app connected to a home, or with another account, a new search begins.
  watch.end();
  await watch.begin(command, { ...account });
  assert.deepEqual(await sees(), [[], false]);
  homes = ['asleep', 'new', 'foreign'];
  await watch.begin('another account', { ...account });
  homes = ['asleep'];
  assert.deepEqual(await sees(), [[], false]);
});
