// A dead notification connection must open again. After sleep it can stay open and silent, and then
// the Mac gets no notifications and no error. Electron, the server and the clock are stand-ins.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const { join } = require('node:path');

const modulePath = join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'notifications.js');
const { EventEmitter } = require('node:events');
const banners = [];
const links = [];
const receipts = [];
class Banner extends EventEmitter {
  constructor(options) { super(); this.options = options; }
  show() { banners.push(this); }
  close() { this.closed = true; this.emit('close'); }
  static async getHistory() { return []; }
}
const load = Module._load;
Module._load = (request, parent, ...rest) => {
  if (parent?.filename === modulePath) {
    if (request === 'electron') return { Notification: Banner, shell: { openExternal: async url => links.push(url) } };
    if (request === './home_api') return { homeRequest: async (url, init) => {
      receipts.push([url, init.method]);
      if (receipts.length === 1) throw new Error('offline');
      return Response.json({ active: true });
    } };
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

test('only display confirms a reminder, replay retries a lost receipt and withdrawal leaves ordinary alerts alone', async (t) => {
  let stream;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    const body = new ReadableStream({ start(controller) { stream = controller; } });
    signal.addEventListener('abort', () => stream.error(new Error('aborted')));
    return new Response(body);
  });
  t.after(forgetNotifications);
  const routes = [];
  holdNotificationStream(route => routes.push(route));
  await settle();
  const send = async data => {
    stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n'));
    await settle();
  };
  const ordinary = { title: 'Update', body: 'Ready', tag: 'work', route: '/#/workspace' };
  const meeting = {
    title: 'Meeting', body: 'Room B', tag: 'reminder:meeting', route: '/#/calendar/event/example',
    button: { label: 'Join', url: 'https://meet.example/room' },
  };
  await send(ordinary);
  banners[0].emit('show');
  assert.equal(banners[0].options.actions, undefined);
  await send(meeting);
  banners[1].emit('failed');
  await send(meeting);
  const banner = banners[2];
  assert.deepEqual(receipts, []);
  assert.deepEqual(banner.options.actions, [{ type: 'button', text: 'Join' }]);
  banner.emit('show');
  await send(meeting);
  assert.equal(banners.length, 3);
  const receipt = ['https://fictional.example/api/notifications/desktop/reminders/reminder%3Ameeting/shown', 'PUT'];
  assert.deepEqual(receipts, [receipt, receipt]);
  banner.emit('action', { actionIndex: 0 });
  assert.deepEqual(links, [meeting.button.url]);
  banner.emit('click');
  assert.deepEqual(routes, [meeting.route]);
  await send({ reminder_tags: [meeting.tag] });
  assert.ok(!banner.closed);
  await send({ reminder_tags: [] });
  assert.ok(banner.closed);
  assert.ok(!banners[0].closed);
});
