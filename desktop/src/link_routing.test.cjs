const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');

const { routeLink, userJustActed, USER_ACTION_WINDOW_MS } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'link_routing.js'));

const { pageMayUse } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'page_permissions.js'));

const clicked = { serverAddress: 'https://panels.test', screensUrl: 'regularstaff://app/', userJustActed: true };
const scripted = { ...clicked, userJustActed: false };

test('an app link opens its app after a click, and does nothing for a page script', () => {
  for (const link of ['slack://channel?id=1', 'zoommtg://zoom.us/join?confno=1', 'vscode://file/a.ts', 'macappstore://apps.apple.com/app/id1475387142']) {
    assert.deepEqual(routeLink(link, clicked), { kind: 'app', url: new URL(link).href });
    assert.deepEqual(routeLink(link, scripted), { kind: 'ignore' });
  }
});

test('remote access, launchers, files and shares stay refused, even after a click', () => {
  for (const link of [
    'rdp://full%20address=s:host', 'ms-rd:subscribe?url=https://x.test', 'jnlp://x.test/app.jnlp',
    'ms-officecmd:{"id":1}', 'ms-onenote:https://x.test/a', 'search-ms:query=a', 'ms-msdt:/id x',
    'vnc://host', 'telnet://host', 'ssh://host', 'x-man-page://ls', 'ms-word:ofe|u|https://x.test/a.docx',
    'file:///etc/passwd', 'smb://host/share', 'javascript:alert(1)', 'regularstaff://setup/',
  ]) {
    assert.equal(routeLink(link, clicked).kind, 'refuse', link);
    assert.equal(routeLink(link, scripted).kind, 'refuse', link);
  }
});

test('web pages, email, and server API and file links open outside the desktop window', () => {
  assert.deepEqual(routeLink('https://github.com/a', scripted), { kind: 'browser', url: 'https://github.com/a' });
  assert.deepEqual(routeLink('mailto:a@b.test', scripted), { kind: 'browser', url: 'mailto:a@b.test' });
  assert.deepEqual(routeLink('https://panels.test/api/meta', scripted), { kind: 'browser', url: 'https://panels.test/api/meta' });
  assert.deepEqual(routeLink('regularstaff://app/files/tickets/t_1/a.html', scripted), { kind: 'browser', url: 'https://panels.test/files/tickets/t_1/a.html' });
  assert.deepEqual(routeLink('https://panels.test/files/tickets/t_1/a.html', scripted), { kind: 'browser', url: 'https://panels.test/files/tickets/t_1/a.html' });
  assert.equal(routeLink('not a link', clicked).kind, 'refuse');
});

test('server preview and path-style links open in the browser with their full address', () => {
  for (const link of [
    'https://panels.test/dev/tickets/example/?mode=preview#result',
    'https://panels.test/review',
  ]) {
    assert.deepEqual(routeLink(link, clicked), { kind: 'browser', url: link });
  }
});

test('root and index links open the screen named by the fragment', () => {
  assert.deepEqual(routeLink('https://panels.test/#/review', clicked), { kind: 'screen', url: 'regularstaff://app/#/review' });
  assert.deepEqual(routeLink('https://panels.test/index.html#/review', clicked), { kind: 'screen', url: 'regularstaff://app/index.html#/review' });
  assert.deepEqual(routeLink('regularstaff://app/#/review', clicked), { kind: 'screen', url: 'regularstaff://app/#/review' });
});

test('a relative preview link opens at the connected server address', () => {
  assert.deepEqual(routeLink('regularstaff://app/dev/tickets/example/?mode=preview#result', clicked), {
    kind: 'browser',
    url: 'https://panels.test/dev/tickets/example/?mode=preview#result',
  });
});

test('a click counts for one second, and no click at all never counts', () => {
  assert.equal(userJustActed(0, 5_000), false);
  assert.equal(userJustActed(5_000, 5_000 + USER_ACTION_WINDOW_MS), true);
  assert.equal(userJustActed(5_000, 5_001 + USER_ACTION_WINDOW_MS), false);
});

test('the app page gets the microphone and Copy, and an artifact gets only Copy after a click and full screen', () => {
  const app = { mainFrame: true, url: 'regularstaff://app/#/review', mediaTypes: [], userJustActed: false };
  const artifact = { ...app, mainFrame: false, url: 'regularstaff://app/files/tickets/t_1/a.html' };
  const voice = { permission: 'media', mediaTypes: ['audio'] };
  assert.equal(pageMayUse({ ...app, ...voice }), true);
  assert.equal(pageMayUse({ ...app, permission: 'media', mediaTypes: ['audio', 'video'] }), false);
  assert.equal(pageMayUse({ ...app, permission: 'clipboard-sanitized-write' }), true);
  assert.equal(pageMayUse({ ...app, url: 'regularstaff://setup/', permission: 'clipboard-sanitized-write' }), true);
  assert.equal(pageMayUse({ ...app, permission: 'clipboard-read' }), false);

  assert.equal(pageMayUse({ ...artifact, ...voice, userJustActed: true }), false);
  assert.equal(pageMayUse({ ...artifact, permission: 'clipboard-sanitized-write' }), false);
  assert.equal(pageMayUse({ ...artifact, permission: 'clipboard-sanitized-write', userJustActed: true }), true);
  assert.equal(pageMayUse({ ...artifact, permission: 'fullscreen' }), true);
  for (const permission of ['clipboard-read', 'geolocation', 'notifications', 'screen-wake-lock', 'local-network-access'])
    assert.equal(pageMayUse({ ...artifact, permission, userJustActed: true }), false, permission);

  for (const url of ['https://example.com/', 'about:srcdoc', undefined])
    assert.equal(pageMayUse({ ...app, url, permission: 'fullscreen' }), false);
});

test('a zoomed preview rounds inward and cannot include a neighboring surface', () => {
  const { previewBounds } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'capture_bounds.js'));
  const size = { x: 200, y: 120, width: 1000, height: 800 };
  const rect = { x: 1.5, y: 31, width: 600, height: 490 };
  assert.deepEqual(previewBounds(rect, 1.25, size), { x: 2, y: 39, width: 749, height: 612 });
  for (const change of [{ width: 1000 }, { height: 0 }, { x: -10 }, { y: NaN }, { width: Infinity }])
    assert.throws(() => previewBounds({ ...rect, ...change }, 1.25, size));
});
