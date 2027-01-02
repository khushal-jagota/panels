import { expect, test, vi } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { AutomaticStartAdmission, write_bindings } from './index.ts';
import type { StartRequest } from './contracts.ts';
import { LONG_PLACE_HOLD_SECONDS } from './config.ts';

function setup() {
  let now = 0;
  const over = new Set<number>();
  const admission = new AutomaticStartAdmission({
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
test('ready starts share a clock tick and waiting starts keep their order and priority', () => {
  const { admission: a, request: r } = setup();
  let reachable = false;
  a.configure_destinations((destination) => destination === HOME_MACHINE_ID || reachable);
  const batch = Array.from({ length: 8 }, (_, i) => r(String(i), 'away'));
  for (const worker of batch) expect(a.try_start(worker)).toBe(false);
  for (const worker of batch) expect(a.try_start(r('home-' + worker.identity))).toBe(true);
  reachable = true;
  expect(a.try_start(batch[7]!)).toBe(false);
  expect(a.try_start(r('chief', 'away', 'supervisor'))).toBe(true);
  for (const worker of batch) expect(a.try_start(worker)).toBe(true);
  const { admission: b, request: q, tick: later } = setup();
  // A decision that joined the line but never asks holds up the others for a moment only.
  expect(b.try_start(q('direct'), { waited_for_machine: false })).toBe(true);
  for (const held of [true, false]) {
    b.join_line(q('stuck', 'away'), { waited_for_machine: true });
    expect(b.try_start(q('second worker', 'away'))).toBe(!held);
    later(5);
  }
  // An agent that moves while its machine is away starts on its new machine.
  reachable = false;
  b.configure_destinations((destination) => destination === HOME_MACHINE_ID || reachable);
  expect(b.try_start(q('moves', 'away'))).toBe(false);
  expect(b.try_start(q('moves'))).toBe(true);
});

test('a queued batch shares one permit and does not delay a new start', () => {
  const { admission: a, request: r } = setup();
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
  expect(a.try_start(r('third'))).toBe(true);
});

test('claim transfer tracks the exact turn until activity or settlement', () => {
  const { admission: a, request: r, tick, over } = setup();
  expect(a.try_start(r('preparation'))).toBe(true);
  expect(a.transfer('preparation', r('claim:1'))).toBe(true);
  expect(a.has_requests(['preparation'])).toBe(false);
  const turn = { conversation_id: 'c', turn_number: 1 };
  a.bind(['claim:1'], turn);
  a.observe({ ...turn, turn_number: 2 });
  expect(a.has_requests(['claim:1'])).toBe(true);
  a.observe({ ...turn });
  expect(a.has_requests(['claim:1'])).toBe(false);
  expect(a.try_start(r('next'))).toBe(true);
  a.bind(['next'], { ...turn, turn_number: 3 });
  a.bind_source({ ...turn, turn_number: 3 }, {});
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  tick(LONG_PLACE_HOLD_SECONDS);
  // A place that stays taken is named once in the log. Time alone gives it to nobody.
  for (let pass = 0; pass < 2; pass++) expect(a.try_start(r('last'))).toBe(true);
  expect(logged.mock.calls).toEqual([
    [expect.stringMatching(/20 minutes: the agent shows no activity yet .*start=next .*c turn=3/)],
  ]);
  logged.mockRestore();
  // No activity came, and nothing told the line that this turn ended.
  expect(a.has_requests(['next'])).toBe(true);
  over.add(3);
  expect(a.try_start(r('last'))).toBe(true);
  expect(
    a.snapshots().find((entry) => entry.request.identity === 'next')?.permit_identity,
  ).toBeNull();
});

test('failed preparation retries while attempted delivery stays uncertain until exact settlement', () => {
  const db = fixture();
  const { admission: a, request: r } = setup();
  const turn = { conversation_id: 'c', turn_number: 1 };
  expect(a.try_start(r('prepare'))).toBe(true);
  a.bind(['prepare'], turn);
  db.write((tx) => write_bindings(tx, turn, a.requests_for(['prepare'])));
  a.failed_attempt(db, { ...turn });
  expect(a.try_start(r('prepare'))).toBe(false);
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
