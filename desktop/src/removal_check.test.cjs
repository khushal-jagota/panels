// Distinct risk: a false erase. The Mac app erases itself only when its own saved home refuses it
// as removed, never on an answer that another address gives, also after a redirect. Real local
// servers and Node's fetch, which follows redirects as Electron's does. No Electron process starts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { join } = require('node:path');

const { savedHomeRemovedThisMac } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'removal_check.js'));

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
    const ask = (address) => savedHomeRemovedThisMac(address, { 'x-panels-client': '{}' }, fetch);
    assert.equal(await ask(home.address), true);
    assert.equal(await ask(redirecting.address), false);
    assert.equal(await ask(otherRefusal.address), false);
  } finally {
    for (const { server } of [other, home, redirecting, otherRefusal]) server.close();
  }
});
