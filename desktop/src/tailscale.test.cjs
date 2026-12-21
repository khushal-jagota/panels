// How setup decides that Tailscale is on. A wrong answer either strands the person on the
// waiting screen or skips the screen when Tailscale is off. No Electron process or Tailscale starts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');

const { statusSaysRunning, isTailscaleAddress, hasTailscaleAddress } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'tailscale.js'));

test('only a Running backend counts as on', () => {
  assert.equal(statusSaysRunning('{"BackendState":"Running","Self":{}}'), true);
  for (const state of ['NeedsLogin', 'Stopped', 'Starting', 'NoState', 'NeedsMachineAuth']) {
    assert.equal(statusSaysRunning(JSON.stringify({ BackendState: state })), false, state);
  }
  assert.equal(statusSaysRunning(''), false);
  assert.equal(statusSaysRunning('The Tailscale CLI failed to start'), false);
});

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

// Finding a home. A wrong answer either offers another person's device as "your" home or never
// finds the home. The devices and account are fictional.
const { findTailscaleHomes } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'tailscale_homes.js'));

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
