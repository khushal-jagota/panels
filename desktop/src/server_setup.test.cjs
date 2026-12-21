// The progress lines that scripts/panels_server_setup.sh prints are the only contract between
// the server and the Mac app. A renamed step or address kind on either side breaks the screen
// silently, so read the real script and check that the app understands every line it reports.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { join } = require('node:path');

const { setupLineEvent } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'server_setup_lines.js'));
const script = readFileSync(join(__dirname, '../../scripts/panels_server_setup.sh'), 'utf8');

test('every progress line the setup script reports becomes an event, not plain output', () => {
  const steps = [...script.matchAll(/^\s*report step (\S+)$/gm)].map((match) => match[1]);
  const addresses = [...script.matchAll(/^\s*wait_for_address (\S+) /gm)].map((match) => match[1]);
  assert.deepEqual(steps, ['checking', 'installing', 'tailscale', 'serve']);
  assert.deepEqual([...new Set(addresses)], ['sign-in', 'https']);
  assert.match(script, /report open "\$kind" "\$address"/);
  assert.match(script, /report done "\$origin"/);
  for (const step of steps)
    assert.deepEqual(setupLineEvent(`regular-staff-setup step ${step}`), { kind: 'step', step });
  for (const purpose of addresses)
    assert.deepEqual(setupLineEvent(`regular-staff-setup open ${purpose} https://login.example/a/1`), {
      kind: 'open', purpose, address: 'https://login.example/a/1',
    });
  assert.deepEqual(setupLineEvent('regular-staff-setup done https://server.tailnet.ts.net'), {
    kind: 'done', origin: 'https://server.tailnet.ts.net',
  });
  assert.deepEqual(setupLineEvent('Make the panels user.'), { kind: 'output', line: 'Make the panels user.' });
});
