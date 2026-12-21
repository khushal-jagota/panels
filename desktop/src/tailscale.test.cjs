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
