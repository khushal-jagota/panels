// How setup decides that Tailscale is on. A wrong answer either strands the person on the
// waiting screen or skips the screen when Tailscale is off. No Electron process or Tailscale starts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');

const { linuxTailscale, tailscaleIsOn, askTools, isTailscaleAddress, hasTailscaleAddress } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'tailscale.js'));

test('Tailscale addresses are 100.64.0.0/10 and fd7a:115c:a1e0::/48 only', () => {
  for (const address of ['100.64.0.1', '100.118.172.84', '100.127.255.254', 'fd7a:115c:a1e0::5e36:ac55', 'FD7A:115C:A1E0:ab12::1']) {
    assert.equal(isTailscaleAddress(address), true, address);
  }
  for (const address of ['100.63.255.255', '100.128.0.1', '10.0.0.4', '192.168.1.20', '127.0.0.1', 'fd7a:115c:a1e1::1', 'fe80::1', '::1']) {
    assert.equal(isTailscaleAddress(address), false, address);
  }
});

test('any interface with a Tailscale address counts as on', () => {
  const entry = (address, family = 'IPv4') => ({ address, family, netmask: '', mac: '', internal: false, cidr: null });
  assert.equal(hasTailscaleAddress({ lo0: [entry('127.0.0.1')], en0: [entry('192.168.1.20')] }), false);
  assert.equal(hasTailscaleAddress({ en0: [entry('192.168.1.20')], utun4: [entry('fe80::1', 'IPv6'), entry('100.101.1.2')] }), true);
  assert.equal(hasTailscaleAddress({}), false);
});

test("Tailscale's own tool decides, and an address counts only when no tool answers", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'regular-staff-tailscale-tools-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const tool = (name, output) => {
    const path = join(folder, name);
    writeFileSync(path, `#!/bin/sh\nprintf '%s' '${output}'\nexit 1\n`, { mode: 0o700 });
    return path;
  };
  const running = tool('running', '{"BackendState":"Running"}');
  const broken = tool('broken', 'The Tailscale CLI failed to start');
  const missing = join(folder, 'missing');
  assert.equal(await linuxTailscale([missing]), 'missing');
  assert.equal(await linuxTailscale([broken]), 'service');
  assert.equal(await linuxTailscale([running]), 'on');
  // Another VPN holds an address in the same range.
  const vpn = { utun4: [{ address: '100.101.1.2' }] };
  for (const state of ['NeedsLogin', 'Stopped', 'Starting', 'NoState', 'NeedsMachineAuth']) {
    const off = tool('off', JSON.stringify({ BackendState: state }));
    assert.equal(await linuxTailscale([off]), state === 'NeedsLogin' ? 'login' : 'stopped');
    assert.equal(await tailscaleIsOn([off, missing], vpn), false, state);
    assert.equal((await askTools([off, running])).tool, running, 'commands go to the tool that runs');
  }
  assert.equal(await tailscaleIsOn([missing, running], {}), true, 'the Homebrew tool alone');
  assert.equal(await tailscaleIsOn([broken, missing], vpn), true, 'no tool answers');
  assert.equal(await tailscaleIsOn([broken, missing], {}), false);
});

// Finding a home. A wrong answer either offers another person's device as "your" home or never
// finds the home. The devices and account are fictional.
const { findTailscaleHomes } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'tailscale_homes.js'));

const status = {
  BackendState: 'Running',
  Self: { DNSName: 'mira-air.tail3f9c2.ts.net.', Online: true, UserID: 7 },
  User: { 7: { LoginName: 'mira@example.com' }, 9: { LoginName: 'sam@example.com' } },
  Peer: {
    a: { DNSName: 'mira-server.tail3f9c2.ts.net.', Online: true, UserID: 7 },
    b: { DNSName: 'mira-phone.tail3f9c2.ts.net.', Online: true, UserID: 7 },
    c: { DNSName: 'old-mini.tail3f9c2.ts.net.', Online: false, UserID: 7 },
    d: { DNSName: 'sam-server.tail3f9c2.ts.net.', Online: true, UserID: 9 },
    e: { DNSName: 'shared-runner.tail3f9c2.ts.net.', Online: true, UserID: 7, Tags: ['tag:server'] },
  },
};

test('only the online devices of this Mac\'s account are asked, and only those that answer are homes', async () => {
  const asked = [];
  const result = await findTailscaleHomes(status, async (address) => { asked.push(address); return address.includes('server'); });
  assert.deepEqual(asked.sort(), ['https://mira-phone.tail3f9c2.ts.net', 'https://mira-server.tail3f9c2.ts.net']);
  assert.deepEqual(result, {
    kind: 'searched', account: 'mira@example.com',
    homes: [{ name: 'mira-server', address: 'https://mira-server.tail3f9c2.ts.net' }],
  });
});

test('setup cannot look when the status is missing, not running, names no account or comes from a tagged Mac', async () => {
  const never = async () => assert.fail('no device may be asked');
  for (const unreadable of [null, 'text', { ...status, BackendState: 'NeedsLogin' }, { ...status, User: {} }, { ...status, Self: {} }, { ...status, Self: { ...status.Self, Tags: ['tag:ci'] } }]) {
    assert.deepEqual(await findTailscaleHomes(unreadable, never), { kind: 'unavailable' });
  }
  assert.deepEqual(await findTailscaleHomes({ ...status, Peer: undefined }, never), { kind: 'searched', account: 'mira@example.com', homes: [] });
});

// Sharing a home on this Mac. Serve that starts before the home trusts only the Tailscale login
// makes every device on the account its owner, and a wrong plan trusts the wrong login. The
// account, devices and home are fictional, and no Tailscale or home runs.
const { sharingPlan, shareHome, TAILSCALE_DNS_SETTINGS } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'home_sharing.js'));

const home = 'http://127.0.0.1:8790';
const running = {
  BackendState: 'Running',
  Self: { DNSName: 'mira-air.tail3f9c2.ts.net.', UserID: 7 },
  User: { 7: { LoginName: 'mira@example.com' } },
  CertDomains: ['mira-air.tail3f9c2.ts.net'],
  CurrentTailnet: { MagicDNSEnabled: true },
};
const plan = { login: 'mira@example.com', origin: 'https://mira-air.tail3f9c2.ts.net' };
const reading = (config) => ({ config });
const servingHome = { TCP: { 443: { HTTPS: true } }, Web: { 'mira-air.tail3f9c2.ts.net:443': { Handlers: { '/': { Proxy: home } } } } };

test('the plan takes the login and address from Tailscale, and says what must change first', () => {
  assert.deepEqual(sharingPlan(running, reading({}), home), plan);
  assert.deepEqual(sharingPlan(running, reading(servingHome), home), plan);
  assert.deepEqual(sharingPlan({ ...running, CertDomains: null }, reading({}), home), { kind: 'https-off', settings: TAILSCALE_DNS_SETTINGS });
  assert.deepEqual(sharingPlan({ ...running, CurrentTailnet: { MagicDNSEnabled: false } }, reading({}), home).kind, 'https-off');
  for (const status of [null, { ...running, BackendState: 'NeedsLogin' }, { ...running, Self: { ...running.Self, Tags: ['tag:server'] } }, { ...running, User: {} }])
    assert.equal(sharingPlan(status, reading({}), home).kind, 'problem', JSON.stringify(status));
  const otherProxy = { ...servingHome, Web: { 'mira-air.tail3f9c2.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } };
  const extraPath = { ...servingHome, Web: { 'mira-air.tail3f9c2.ts.net:443': { Handlers: { '/': { Proxy: home }, '/files': { Path: '/tmp' } } } } };
  const open = { ...servingHome, AllowFunnel: { 'mira-air.tail3f9c2.ts.net:443': true } };
  for (const serve of [otherProxy, extraPath, open, { Foreground: { session: servingHome } }]) assert.equal(sharingPlan(running, reading(serve), home).kind, 'problem');
  assert.equal(sharingPlan(running, null, home).kind, 'problem');
});

function fakeSteps(overrides = {}) {
  const calls = [];
  let pending = null;
  let restarted = false;
  let clock = 0;
  const steps = {
    home,
    status: async () => running,
    inUse: () => true,
    serveStatus: async () => reading({}),
    pending: () => pending,
    remember: (value) => { calls.push(value ? 'remember' : 'forget'); pending = value; },
    setHome: async () => { calls.push('setHome'); restarted = true; return { kind: 'taken' }; },
    loopbackOwner: async () => { calls.push('owner?'); return restarted ? 'refused' : 'owner'; },
    homeAddress: async () => plan.origin,
    takeName: async () => ({ kind: 'taken' }),
    serve: async () => { calls.push('serve'); return null; },
    ownerAnswersAt: async (origin) => { calls.push(`answers ${origin}`); return true; },
    switchTo: async (origin) => { calls.push(`switch ${origin}`); },
    wait: async (ms) => { clock += ms; },
    now: () => clock,
    ...overrides,
  };
  return { steps, calls, pendingNow: () => pending, setPending: (value) => { pending = value; } };
}

test('Serve starts only after loopback stops being the owner, and the app moves last', async () => {
  const run = fakeSteps();
  assert.deepEqual(await shareHome(run.steps), { kind: 'shared', address: plan.origin });
  assert.deepEqual(run.calls, ['remember', 'setHome', 'owner?', 'serve', `answers ${plan.origin}`, `switch ${plan.origin}`, 'forget']);

  // The home never stops trusting loopback: Serve must not start.
  const stuck = fakeSteps({ loopbackOwner: async () => null });
  const result = await shareHome(stuck.steps);
  assert.equal(result.kind, 'problem');
  assert.equal(result.changed, true);
  assert.ok(!stuck.calls.includes('serve'));
  assert.deepEqual(stuck.pendingNow(), plan);

  // A home that takes ten seconds for each answer does not make the wait ten times as long.
  let [clock, asked] = [0, 0];
  const slow = fakeSteps({ now: () => clock, loopbackOwner: async () => { clock += 10_000; asked += 1; return null; } });
  await shareHome(slow.steps);
  assert.ok(asked <= 10, `asked ${asked} times`);
});

test('a home that refuses keeps nothing, and a stopped run continues without asking the home again', async () => {
  const refused = fakeSteps({ setHome: async () => ({ kind: 'refused', problem: 'This home already trusts a Tailscale login.' }) });
  assert.deepEqual(await shareHome(refused.steps), { kind: 'problem', problem: 'This home already trusts a Tailscale login.' });
  assert.equal(refused.pendingNow(), null);

  const resumed = fakeSteps({ loopbackOwner: async () => 'refused' });
  resumed.setPending(plan);
  assert.equal((await shareHome(resumed.steps)).kind, 'shared');
  assert.ok(!resumed.calls.includes('setHome'));
  assert.ok(!resumed.calls.includes('remember'));

  // A stopped run for a home that never took the settings, such as a reinstalled one, starts again.
  const reinstalled = fakeSteps();
  reinstalled.setPending(plan);
  assert.equal((await shareHome(reinstalled.steps)).kind, 'shared');
  assert.deepEqual(reinstalled.calls.slice(0, 4), ['owner?', 'remember', 'setHome', 'owner?']);
});
