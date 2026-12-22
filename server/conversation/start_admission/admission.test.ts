import { expect, test, vi } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { AutomaticStartAdmission, write_bindings } from './index.ts';
import type { StartRequest } from './contracts.ts';
import { LONG_PLACE_HOLD_SECONDS } from './config.ts';

function setup(limit = 4) {
  let now = 0;
  const over = new Set<number>();
  const admission = new AutomaticStartAdmission({
    limit,
    clock: () => now,
    turn_is_over: (turn) => over.has(turn.turn_number),
  });
  const request = (
    identity: string,
    destination = HOME_MACHINE_ID,
    work_class: StartRequest['work_class'] = 'worker',
  ): StartRequest => ({ identity, destination, work_class });
  return {
    admission,
    request,
    over,
    tick: (seconds = 1) => {
      now += seconds;
    },
  };
}

// Risk: the oldest start cannot go and stops all others, as on 12 November, or it asks after the
// new ones at each pass and never gets its turn. New Tickets do ask before an older Worker.
test('the line keeps its order, its priorities and the last slot while a waiting start still asks', () => {
  const { admission: a, request: r, tick } = setup();
  let reachable = false;
  a.configure_destinations((destination) => destination === HOME_MACHINE_ID || reachable);
  expect(a.try_start(r('absent', 'away'))).toBe(false);
  expect(a.try_start(r('first'))).toBe(true);
  expect(a.try_start(r('older'))).toBe(false);
  expect(a.try_start(r('younger'))).toBe(false);
  expect(a.try_start(r('chief', HOME_MACHINE_ID, 'supervisor'))).toBe(false);
  tick();
  expect(a.try_start(r('older'))).toBe(false);
  expect(a.try_start(r('chief', HOME_MACHINE_ID, 'supervisor'))).toBe(true);
  tick();
  expect(a.try_start(r('younger'))).toBe(false);
  expect(a.try_start(r('older'))).toBe(true);
  reachable = true;
  expect(a.try_start(r('absent', 'away'))).toBe(true);
  // Now the oldest Worker stops asking. It holds up the others only until that is clear.
  for (const done of ['first', 'chief', 'older', 'younger']) a.finish(done);
  tick();
  expect(a.try_start(r('starts'))).toBe(true);
  expect(a.try_start(r('cannot go'))).toBe(false);
  expect(a.try_start(r('old'))).toBe(false);
  for (let pass = 0; pass < 3; pass++) {
    tick();
    expect(a.try_start(r(`new ${pass}`))).toBe(false);
    expect(a.try_start(r('old'))).toBe(pass === 2);
  }
  // A pass can take longer than any fixed time. The one that asked in the last pass still waits.
  expect(a.try_start(r('next old'))).toBe(false);
  for (const holder of ['starts', 'old']) {
    a.finish(holder);
    tick(60);
  }
  expect(a.try_start(r('new in a slow pass'))).toBe(false);
  expect(a.try_start(r('next old'))).toBe(true);
  // Askers with fast passes do not overtake one with slow passes.
  const { admission: c, request: p, tick: wait } = setup();
  for (const holder of ['holder 1', 'holder 2', 'holder 3']) {
    expect(c.try_start(p(holder))).toBe(true);
    wait();
  }
  expect(c.try_start(p('slow'))).toBe(false);
  wait(4);
  expect(c.try_start(p('slow'))).toBe(false);
  for (let second = 0; second < 6; second++) {
    wait();
    expect(c.try_start(p('fast'))).toBe(false);
  }
  c.finish('holder 1');
  expect(c.try_start(p('fast'))).toBe(false);
  expect(c.try_start(p('slow'))).toBe(true);
  // A gap of hours is no pace. One that stops asking after it holds up nobody for long.
  c.finish('fast');
  expect(c.try_start(p('asked before and after an absence'))).toBe(false);
  wait(8 * 60 * 60);
  expect(c.try_start(p('asked before and after an absence'))).toBe(false);
  c.finish('holder 2');
  wait(11);
  expect(c.try_start(p('newest'))).toBe(false);
  expect(c.try_start(p('newest'))).toBe(true);

  // Each machine keeps its last slot for a supervisor.
  const { admission: b, request: q, tick: later } = setup(2);
  b.configure_destinations((destination) => destination === HOME_MACHINE_ID || reachable);
  expect(b.try_start(q('worker', 'away'))).toBe(true);
  later();
  expect(b.try_start(q('second worker', 'away'))).toBe(false);
  expect(b.try_start(q('manager', 'away', 'supervisor'))).toBe(true);
  // A decision of the User starts at once, also when all slots are taken, and automatic starts
  // wait for it. One that waited for its machine goes first in the line.
  expect(b.try_start(q('decision', 'away'), { waited_for_machine: false })).toBe(true);
  // Also with a decision above their share, Workers leave the last slot to a supervisor.
  b.finish('manager');
  later();
  expect(b.try_start(q('chief', 'away', 'supervisor'))).toBe(true);
  for (const done of ['worker', 'chief']) b.finish(done);
  later();
  expect(b.try_start(q('second worker', 'away'))).toBe(false);
  expect(b.try_start(q('waited', 'away'), { waited_for_machine: true })).toBe(false);
  b.finish('decision');
  expect(b.try_start(q('second worker', 'away'))).toBe(false);
  expect(b.try_start(q('waited', 'away'), { waited_for_machine: true })).toBe(true);
  // A decision that joined the line but never asks holds up the others for a moment only.
  b.finish('waited');
  for (const held of [true, false]) {
    b.join_line(q('stuck', 'away'), { waited_for_machine: true });
    expect(b.try_start(q('second worker', 'away'))).toBe(!held);
    later(5);
  }
  // An agent that moves while its machine is away starts on its new machine.
  reachable = false;
  expect(b.try_start(q('moves', 'away'))).toBe(false);
  expect(b.try_start(q('moves'))).toBe(true);
});

test('queueing refunds only unattempted latest grants and a batch shares one permit', () => {
  const { admission: a, request: r } = setup(2);
  expect(a.try_start(r('first'))).toBe(true);
  a.queue('first');
  expect(a.try_start(r('second'))).toBe(true);
  a.queue('second');
  a.mark_eligible(['first', 'second']);
  expect(a.begin_queued(['first', 'second'])).toBe(true);
  expect(new Set(a.snapshots().map((entry) => entry.permit_identity))).toEqual(new Set(['first']));
  a.bind(['first', 'second'], { conversation_id: 'c', turn_number: 1 });
  a.bind_source({ conversation_id: 'c', turn_number: 1 }, {});
  a.queue('first');
  a.queue('second');
  expect(a.try_start(r('third'))).toBe(false);
});

test('claim transfer retains one pacing charge and any end of its turn frees the place', () => {
  const { admission: a, request: r, tick, over } = setup(2);
  expect(a.try_start(r('preparation'))).toBe(true);
  expect(a.transfer('preparation', r('claim:1'))).toBe(true);
  expect(a.has_requests(['preparation'])).toBe(false);
  const turn = { conversation_id: 'c', turn_number: 1 };
  a.bind(['claim:1'], turn);
  a.observe({ ...turn, turn_number: 2 });
  expect(a.has_requests(['claim:1'])).toBe(true);
  a.observe({ ...turn });
  expect(a.has_requests(['claim:1'])).toBe(false);
  expect(a.try_start(r('next'))).toBe(false);
  tick();
  expect(a.try_start(r('next'))).toBe(true);
  a.bind(['next'], { ...turn, turn_number: 3 });
  a.bind_source({ ...turn, turn_number: 3 }, {});
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  tick(LONG_PLACE_HOLD_SECONDS);
  // A place that stays taken is named once in the log. Time alone gives it to nobody.
  for (let pass = 0; pass < 2; pass++) expect(a.try_start(r('last'))).toBe(false);
  expect(logged.mock.calls).toEqual([
    [expect.stringMatching(/20 minutes: the agent shows no activity yet .*start=next .*c turn=3/)],
  ]);
  logged.mockRestore();
  // No activity came, and nothing told the line that this turn ended.
  over.add(3);
  expect(a.try_start(r('last'))).toBe(true);
});

test('failed preparation retries while attempted delivery stays uncertain until exact settlement', () => {
  const db = fixture();
  const { admission: a, request: r, tick } = setup();
  const turn = { conversation_id: 'c', turn_number: 1 };
  expect(a.try_start(r('prepare'))).toBe(true);
  a.bind(['prepare'], turn);
  db.write((tx) => write_bindings(tx, turn, a.requests_for(['prepare'])));
  a.failed_attempt(db, { ...turn });
  expect(a.try_start(r('prepare'))).toBe(false);
  tick();
  expect(a.begin_queued(['prepare'])).toBe(true);
  a.bind(['prepare'], turn);
  a.persist_bindings(db, turn);
  const source = {};
  a.bind_source({ ...turn }, source);
  a.failed_attempt(db, { ...turn });
  expect(a.snapshots()[0].state).toBe('uncertain');
  a.retain_deferred('prepare', new Set());
  expect(a.has_requests(['prepare'])).toBe(true);
  a.retire_source(db, {});
  expect(a.has_requests(['prepare'])).toBe(true);
  a.retire_source(db, source);
  expect(a.snapshots()).toEqual([]);
});
