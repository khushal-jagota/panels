// Run: npm --prefix desktop run test:capture
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { test } = require('node:test');
const { besideWindow, macOSAsked, permissionGuide } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'capture_guide.js'));

const page = { x: 150, y: 50, width: 715, height: 625 }, dialog = { x: 380, y: 180, width: 260, height: 360 }, question = { x: 280, y: 150, width: 460, height: 180 };
const nothing = { allowed: false, settingsInFront: false };
const inSettings = { ...nothing, settings: page, settingsInFront: true };
/** One look each second. */
function walk(from, looks) {
  const look = permissionGuide(from, 0);
  return looks.map((seen, second) => {
    const step = look({ ...nothing, ...seen }, seen.app === true, second * 1000);
    return step.do === 'show' ? step.notice.title : step.do;
  });
}

// Risk: macOS shows its windows in an order that differs by version and by what the person did before, and the guide then names a button that is not there.
test('the guide names the button of the window that macOS shows', () => {
  assert.deepEqual(walk('question', [{}, { question }, {}, inSettings, { ...inSettings, dialog }, inSettings,
    { ...inSettings, allowed: true, dialog }, { ...inSettings, allowed: true, dialog }, { ...inSettings, allowed: true }, { ...inSettings, allowed: true }, { ...inSettings, allowed: true }]),
  ['wait', 'Choose Open System Settings', 'wait', 'Turn on Regular Staff', 'Enter your password', 'Turn on Regular Staff',
    'Choose Quit & Reopen', 'Choose Quit & Reopen', 'wait', 'wait', 'One step left']);
  assert.deepEqual(walk('question', [{ question }, {}, {}, {}, {}]).slice(-2), ['denied', 'denied'], 'Deny leaves System Settings closed');
  assert.deepEqual(walk('question', [{ question }, { settings: page }, { settings: page }, { settings: page }]).at(-1), 'denied', 'System Settings can be open behind the earlier app');
  assert.deepEqual(walk('question', [{ question }, ...Array(5).fill({ settingsOpening: true }), inSettings]).slice(-2), ['wait', 'Turn on Regular Staff'], 'a slow start of System Settings is not Deny');
  assert.deepEqual(walk('question', [{}, {}, {}, {}, {}]), ['wait', 'wait', 'wait', 'openSettings', 'Turn on Regular Staff'], 'macOS asks only once');
  assert.deepEqual(walk('settings', [{}, { allowed: true, app: true }]), ['Turn on Regular Staff', 'allowed'], 'a macOS that needs no new start');
  const answers = [null, { asked: true }, { asked: 'com.khushaljagota.panels.desktop' }, { asked: 'com.regularstaff.desktop' }];
  assert.deepEqual(answers.map(macOSAsked), [false, false, false, true], 'an answer for the earlier ID leaves this app out of the list');
  const long = walk('settings', Array(30).fill(inSettings));
  assert.ok(long.every(title => title === 'Turn on Regular Staff'));
  const first = permissionGuide('settings', 0)(inSettings, false, 0);
  assert.match(first.notice.text, /press [ +]+and choose Regular Staff in Applications/);
});

test('the guide never covers the window of macOS while there is room', () => {
  const size = { width: 432, height: 70 }, area = { x: 0, y: 25, width: 1440, height: 875 };
  const apart = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  for (const window of [page, { ...page, y: 270 }, { x: 900, y: 100, width: 540, height: 800 }, { x: 0, y: 25, width: 1440, height: 700 }]) {
    const at = besideWindow(size, area, window);
    assert.ok(apart(at, window), JSON.stringify(at));
    assert.ok(at.x >= 0 && at.x + at.width <= 1440 && at.y >= 25 && at.y + at.height <= 900);
  }
  assert.deepEqual(besideWindow(size, area), { ...size, x: 504, y: 812 });
});
