// The server's side of a setup is an SSH server and the lines of scripts/panels_server_setup.sh.
// The SSH server here is the one that ssh2 includes. The script never runs in this file: a stub
// answers in its place. The workflow "First server and machine installation" runs the real one.
const assert = require('node:assert/strict');
const { generateKeyPairSync, createHash } = require('node:crypto');
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');
const { Server, utils } = require('ssh2');

const build = process.env.PANELS_DESKTOP_TEST_BUILD;
const { readSetupLine, safeTailscalePage } = require(join(build, 'server_setup_lines.js'));
const { SERVER_SETUP_SENTENCES } = require(join(build, 'server_setup_results.js'));
const { setUpServer } = require(join(build, 'server_setup.js'));
const script = readFileSync(join(__dirname, '../../scripts/panels_server_setup.sh'), 'utf8');

const PASSWORD = 'fictional-password';
const ORIGIN = 'https://server.fictional.ts.net';
const folder = mkdtempSync(join(tmpdir(), 'panels-server-setup-'));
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
async function server(t, { key = firstKey, authenticate, setup, uid = 0 }) {
  const seen = { names: [], passwords: 0, commands: [], inputs: [] };
  const sockets = new Set();
  const make = (hostKeyNow) =>
    new Server({ hostKeys: [hostKeyNow] }, (client) => {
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
          } else if (command.includes('systemctl stop')) finish(0);
          else setup(channel, finish, client);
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
const freshFile = () => join(folder, `keys-${(lists += 1)}.json`);
async function setUp(port, more = {}, signal) {
  const events = [];
  const request = {
    host: '127.0.0.1', port, password: PASSWORD, script: 'echo never run', tailscaleCommand: [tailscale],
    keysFile: freshFile(), knownHostsFile: join(folder, 'absent'), ...more,
  };
  const result = await setUpServer(request, (event) => { events.push(event); more.onEvent?.(event); }, signal);
  // Every result has a sentence, and no result, event or file carries the password.
  assert.ok(result.sentence);
  assert.ok(!JSON.stringify([result, events]).includes(PASSWORD));
  if (existsSync(request.keysFile)) assert.ok(!readFileSync(request.keysFile, 'utf8').includes(PASSWORD));
  return { result, events, request };
}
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
  const refusals = [...script.matchAll(/(?:\bfail|leave_result refused) ([a-z][a-z-]+) "/g)].map((match) => match[1]);
  assert.ok(refusals.length > 20);
  for (const name of refusals) {
    assert.ok(Object.hasOwn(SERVER_SETUP_SENTENCES, name), name);
    assert.deepEqual(readSetupLine(`regular-staff-setup refused ${name} In words.`), {
      kind: 'refused', name, sentence: 'In words.',
    });
  }
});

test('a first server is remembered before the password goes out, and split lines arrive whole', async (t) => {
  const keysFile = freshFile();
  let savedInTime;
  const { port, seen } = await server(t, {
    uid: 1000,
    authenticate: (attempt) => {
      if (attempt.method === 'password') savedInTime = existsSync(keysFile);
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
  const { result, events } = await setUp(port, { keysFile, timeZone: 'Europe/Berlin' });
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
  assert.match(seen.commands[1], /sudo -S -p '' sh '\/tmp\/f' '--detach' '--owner-login' 'pat@example.com' '--tailnet' 'fictional.ts.net' '--time-zone' 'Europe\/Berlin'/);
});

test('a changed key never gets the password until the person accepts exactly that key', async (t) => {
  const { port, seen, changeKey } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const keysFile = freshFile();
  assert.equal((await setUp(port, { keysFile })).result.name, 'done');

  await changeKey(secondKey);
  seen.names.length = seen.passwords = 0;
  const { result } = await setUp(port, { keysFile });
  assert.equal(result.name, 'changed-key');
  assert.deepEqual(result.key, { address: `[127.0.0.1]:${port}`, fingerprint: fingerprint(secondKey) });

  // A third key between the question and the answer, and an answer about another address.
  await changeKey(thirdKey);
  const third = (await setUp(port, { keysFile, acceptedKey: result.key })).result;
  assert.equal(third.name, 'changed-key');
  assert.equal(third.key.fingerprint, fingerprint(thirdKey));
  const elsewhere = { ...third.key, address: 'other.example' };
  assert.equal((await setUp(port, { keysFile, acceptedKey: elsewhere })).result.name, 'changed-key');
  assert.deepEqual(seen.names, []);
  assert.equal(seen.passwords, 0);

  assert.equal((await setUp(port, { keysFile, acceptedKey: third.key })).result.name, 'done');
  assert.equal((await setUp(port, { keysFile })).result.name, 'done');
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
  const keysFile = freshFile();
  assert.equal((await attempt(known(secondKey), { keysFile, acceptedKey: changed.key })).name, 'done');
  assert.equal((await attempt(known(secondKey), { keysFile })).name, 'done');
});

test('a list of keys that cannot be read or saved stops the setup without the password', async (t) => {
  const { port, seen } = await server(t, { authenticate: takesPassword, setup: succeeds });
  const damaged = freshFile();
  writeFileSync(damaged, '{');
  assert.equal((await setUp(port, { keysFile: damaged })).result.name, 'stopped');
  assert.equal((await setUp(port, { keysFile: join(tailscale, 'keys.json') })).result.name, 'stopped');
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
  assert.match(running.seen.commands.at(-1), /flock .*start\.lock systemctl stop --no-block regular-staff-setup\.service/);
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
  const before = { HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK };
  t.after(() => {
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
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
