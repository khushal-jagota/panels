// Guards against a false erase: only the Mac app's own saved home may refuse it as removed, never
// another address, even after a redirect or a change of server.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { join } = require('node:path');

const { savedHomeRemovedThisMac } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'removal_check.js'));

async function serve(answer) {
  const server = createServer(answer);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, address: `http://127.0.0.1:${server.address().port}` };
}
const refuse = (code) => (_request, response) => {
  response.writeHead(410, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { code, message: 'x', detail: {} } }));
};

test('only the saved home itself can say that this Mac was removed', async () => {
  const other = await serve(refuse('device_removed'));
  const home = await serve(refuse('device_removed'));
  const redirecting = await serve((_request, response) => {
    response.writeHead(302, { location: `${other.address}/api/meta` });
    response.end();
  });
  const otherRefusal = await serve(refuse('gone'));
  try {
    let held = home.address;
    const ask = (address) => savedHomeRemovedThisMac(address, { 'x-regular-staff-client': '{}' }, fetch, () => held === home.address);
    assert.equal(await ask(home.address), true);
    assert.equal(await ask(redirecting.address), false);
    assert.equal(await ask(otherRefusal.address), false);
    const asked = ask(home.address);
    held = other.address;
    assert.equal(await asked, false, 'the app changed to another server while the first one answered');
  } finally {
    for (const { server } of [other, home, redirecting, otherRefusal]) server.close();
  }
});
