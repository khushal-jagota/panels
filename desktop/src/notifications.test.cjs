// A dead notification connection must open again. After sleep it can stay open and silent, and then
// the Mac gets no notifications and no error. Electron, the server and the clock are stand-ins.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const { join } = require('node:path');

const modulePath = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'notifications.js');
const load = Module._load;
Module._load = (request, parent, ...rest) => {
  if (parent?.filename === modulePath) {
    if (request === 'electron') return { Notification: class {} };
    if (request === './server_address') return { serverAddress: () => 'https://fictional.example' };
    if (request === './client_identity') return { desktopIdentityHeaders: () => ({}) };
  }
  return load(request, parent, ...rest);
};
const { holdNotificationStream, forgetNotifications } = require(modulePath);

const settle = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate); };

test('the notification connection opens again after 2.5 silent signal times, and a signal keeps it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streams = [];
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    let stream;
    const body = new ReadableStream({ start: (controller) => { stream = controller; } });
    signal.addEventListener('abort', () => stream.error(new Error('aborted')));
    streams.push((text) => stream.enqueue(new TextEncoder().encode(text)));
    return new Response(body);
  });
  t.after(forgetNotifications);
  const pass = async (ms) => { t.mock.timers.tick(ms); await settle(); };
  const RECONNECT_MS = 5_000;

  holdNotificationStream(() => {});
  await settle();
  streams[0]('data: {"heartbeat_ms":15000}\n\n');
  await settle();
  await pass(37_499);
  streams[0](': keep-alive\n\n');
  await settle();
  await pass(37_499);
  await pass(1);
  await pass(RECONNECT_MS);
  assert.equal(streams.length, 2, 'silent for 37.5 seconds after the last signal');

  // The server's own time counts, not a number in the app.
  streams[1]('data: {"heartbeat_ms":20000}\n\n');
  await settle();
  await pass(49_999);
  await pass(1);
  assert.equal(streams.length, 2);
  await pass(RECONNECT_MS);
  assert.equal(streams.length, 3);
});
