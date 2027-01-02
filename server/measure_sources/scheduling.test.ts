import { answer } from '../database_readers/reads.ts';
import { SourceScheduleParticipant } from './scheduling.ts';
import { control } from '../schedules/control.ts';
import { due } from '../due/index.ts';
import { run_due } from '../schedules/clock.ts';
import { settings, save, schedule, stop } from '../schedules/data.ts';
import { CHIEF, type Principal } from '../core/contracts.ts';
import { expect, test, vi } from 'vitest';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import type { Database } from '../core/database/contracts.ts';
import { OWNER } from '../core/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { loadConfig } from '../core/config.ts';
import { TestClock } from '../core/clock.ts';
import type { OwnedAreaContext } from '../core/authority/register.ts';
import type { RunAdmission, RunResult, SourceRuntime } from './contracts.ts';
import { failure } from './contracts.ts';
import { create_source, set_schedule, submit_script, delete_source } from './actions.ts';
import { request_run, claim_run } from './run_actions.ts';
import { read_run } from './data.ts';
import { SourceDispatcher } from './dispatcher.ts';
import { occurrences } from '../schedules/logic/timing.ts';
import { latest_due_slot } from './logic/local_time.ts';
import { compose_background_services } from '../lifecycle/background.ts';
import { SourceScheduleLoop } from './schedule_loop.ts';
import { ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
function scripted_source(database: Database, name: string, now: number) {
  const actor = { principal: OWNER, now };
  return database.write((sql) => {
    const source = create_source(
      sql,
      {
        name,
        scope: { project_id: 'project_other', account: name },
        responsible: { kind: 'chief', id: 'chief' },
      },
      actor,
    );
    return submit_script(
      sql,
      source.id,
      { text: '// never executed', expected_revision: source.source_revision },
      actor,
    );
  });
}

test('daily schedules reject non-ASCII digits and respect DST and the 24-hour boundary', () => {
  vi.stubEnv('TZ', 'Europe/Berlin');
  try {
    const database = fixture();
    const now = new Date('2026-10-27T09:06:00+01:00');
    const actor = { principal: OWNER, now: Date.parse('2026-10-27T09:00:00+01:00') / 1000 };
    const source = scripted_source(database, 'daily', actor.now);
    const AGENT: Principal = { kind: 'manager', id: 'm' };
    database.write((tx) => {
      tx.run(
        "INSERT INTO managers(id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m','Garden','codex','sample-primary',0,0,1,1)",
      );
      tx.run(
        "UPDATE measure_sources SET responsible_kind='manager',responsible_manager_id=? WHERE id=?",
        [AGENT.id, source.id],
      );
    });
    const save_chart = (local_time: string) =>
      database.write((sql) =>
        set_schedule(
          sql,
          source.id,
          { enabled: true, local_time, expected_revision: source.source_revision },
          actor,
        ),
      );
    expect(() => save_chart('09:0５')).toThrow('５');
    const saved = save_chart('09:05');
    expect(latest_due_slot(saved.local_time!, now)?.toISOString()).toBe('2026-10-27T08:05:00.000Z');

    const chart = () => database.read(settings)[0]!.charts![0]!;
    expect(chart()).toMatchObject({
      id: source.id,
      revision: saved.source_revision,
      on: true,
      local_time: '09:05',
    });
    const listed = (actor: Principal, charts_only: boolean) =>
      JSON.parse(Buffer.from(answer(database, 'schedules', { actor, charts_only })).toString());
    expect(listed(OWNER, false)).toEqual(database.read(settings));
    expect(listed(AGENT, true)).toEqual([chart()]);
    expect(listed({ kind: 'manager', id: 'elsewhere' }, true)).toEqual([]);
    const edit = (principal: Principal, fields: Record<string, unknown>) => {
      const revision = chart().revision;
      database.write((tx) =>
        control(
          tx,
          principal,
          { kind: 'chart', id: source.id, revision, ...fields },
          actor.now + 600,
        ),
      );
    };
    edit(AGENT, { on: false });
    edit(OWNER, { times: ['09:10'] });
    expect(chart()).toMatchObject({ on: false, local_time: '09:10' });
    edit(AGENT, { on: true });
    edit(OWNER, { on: false });
    expect(() =>
      database.write((tx) => delete_source(tx, source.id, { principal: AGENT })),
    ).toThrow('Only the User');
    expect(() =>
      database.write((tx) =>
        create_source(
          tx,
          {
            name: 'Daily',
            scope: { project_id: 'project_other', account: 'daily' },
            responsible: AGENT,
          },
          { ...actor, principal: AGENT },
        ),
      ),
    ).toThrow('Only the User');
    edit(AGENT, { times: ['08:30'] });
    expect(chart()).toMatchObject({ on: false, local_time: '08:30' });
    expect(() => edit(AGENT, { on: true })).toThrow('Only the User');
    expect(() => edit(OWNER, { on: true, revision: saved.source_revision })).toThrow();
    // The Boss can end the pause of the User, and its own pause does not lock out the Manager.
    edit(CHIEF, { on: true });
    expect(chart().on).toBe(true);
    edit(CHIEF, { on: false });
    edit(AGENT, { on: true });
    expect(chart().on).toBe(true);
    expect(
      database.read((sql) =>
        sql.get('SELECT schedule_from FROM measure_sources WHERE id=?', [source.id]),
      ),
    ).toMatchObject({ schedule_from: actor.now + 600 });

    // The same name on a plain wake cannot change the chart.
    const wake = database.write((tx) =>
      save(
        tx,
        AGENT,
        'daily',
        { daily: true, zone: 'Europe/Berlin', times: ['09:05'], note: 'Check harvest' },
        actor.now,
        false,
      ),
    );
    const key = { kind: 'wake', id: wake.id };
    database.write((tx) => control(tx, OWNER, { ...key, on: false }, actor.now));
    expect(() => database.write((tx) => stop(tx, AGENT, 'daily'))).toThrow('Only the User');
    expect(() => database.write((tx) => save(tx, AGENT, 'Daily', {}, actor.now, false))).toThrow(
      'Only the User',
    );
    database.write((tx) => control(tx, AGENT, { ...key, times: ['09:06'] }, actor.now));
    database.write((tx) => run_due(tx, wake.id!, actor.now + 600));
    expect(database.read(settings)[0]!.schedules[0]).toMatchObject({
      paused: true,
      next_at: null,
      last_at: null,
    });
    expect(() =>
      database.write((tx) => control(tx, AGENT, { ...key, on: true }, actor.now + 600)),
    ).toThrow('Only the User');
    database.write((tx) => control(tx, CHIEF, { ...key, on: true }, actor.now + 600));
    expect(database.read(settings)[0]!.schedules[0]).toMatchObject({
      paused: false,
      next_at: actor.now + 86400 + 360,
      last_at: null,
    });
    expect(chart().local_time).toBe('08:30');

    const once = database.write((tx) =>
      save(
        tx,
        AGENT,
        'once',
        { once: '2026-10-27', zone: 'Europe/Berlin', times: ['09:10'], note: 'Check harvest' },
        actor.now,
        false,
      ),
    );
    const onceKey = { id: once.id, kind: 'wake' };
    database.write((tx) => control(tx, OWNER, { ...onceKey, on: false }, actor.now));
    const tomorrow = actor.now + 86400;
    database.write((tx) =>
      control(tx, OWNER, { ...onceKey, times: ['09:30'], once: '2026-10-28' }, tomorrow),
    );
    expect(database.read((sql) => schedule(sql, AGENT, 'once'))).toMatchObject({
      paused_by: 'owner',
      next_at: tomorrow + 1800,
      last_at: null,
    });
    database.write((tx) => control(tx, OWNER, { ...onceKey, on: true }, tomorrow + 3600));
    expect(database.read((sql) => schedule(sql, AGENT, 'once'))).toMatchObject({
      paused_by: null,
      next_at: null,
      last_at: tomorrow + 1800,
      result: 'skipped',
    });
    database.write((tx) => stop(tx, AGENT, 'once'));

    // A Manager names its own zone. A gap advances the time, a fold uses only its first instant.
    const rule = { zone: 'Europe/London', times: ['01:30'], repeat: { daily: true as const } };
    for (const instant of ['2026-03-29T01:30:00Z', '2026-10-25T00:30:00Z']) {
      const at = Date.parse(instant) / 1000;
      expect(occurrences(rule, at - 1).next).toBe(at);
      expect(occurrences(rule, at + 3600).latest).toBe(at);
      expect(occurrences(rule, at).next).toBeGreaterThan(at + 3600);
    }
    const cases = [
      ['02:30', '2026-03-29T03:30:00+02:00', '2026-03-28T01:30:00.000Z'],
      ['02:30', '2026-03-29T03:30:01+02:00', null],
      ['02:30', '2026-10-25T02:15:00+01:00', '2026-10-25T00:30:00.000Z'],
      ['09:00', '2026-10-27T08:59:00+01:00', '2026-10-26T08:00:00.000Z'],
    ];
    for (const [time, now, expected] of cases)
      expect(latest_due_slot(time!, new Date(now!))?.toISOString() ?? null).toBe(expected);
  } finally {
    vi.unstubAllEnvs();
  }
});
const result = (interrupted = false): RunResult => ({
  observations: [],
  dataset_results: [],
  failure: interrupted ? failure('interrupted') : null,
  metrics: {
    request_count: 0,
    response_bytes: 0,
    child_output_bytes: 0,
    elapsed_milliseconds: 0,
    script_cpu_milliseconds: 0,
  },
});
test('two source executions retain per-source exclusion and drain cancellation before ownership ends', async () => {
  const changes = new ChangeSignal();
  const database = fixture({ onChange: () => changes.emit() });
  const path = fixture_path(database);
  const clock = new TestClock('2027-01-01T08:30:00+14:00');
  const context: OwnedAreaContext = {
    database,
    changes,
    clock,
    config: loadConfig('/missing-unit13-config', {
      REGULAR_STAFF_DB_PATH: path,
      REGULAR_STAFF_TEST_MODE: '1',
    }),
    saved_keys: saved_keys_at(database, fixture_path(database)),
    assert_database_owned() {
      if (!owned) throw new Error('ownership ended');
    },
  };
  let owned = true;
  const pending = new Map<string, (result: RunResult) => void>();
  const cancelled = new Set<string>();
  const runtime: SourceRuntime = {
    execute(admission: RunAdmission) {
      return new Promise<RunResult>((resolve) => {
        if (cancelled.has(admission.run.id)) resolve(result(true));
        else pending.set(admission.run.id, resolve);
      });
    },
    cancel(id) {
      cancelled.add(id);
      pending.get(id)?.(result(true));
    },
  };
  const first = scripted_source(database, 'first', clock.nowUnix()),
    second = scripted_source(database, 'second', clock.nowUnix());
  const enqueue = (id: string) =>
    database.write((sql) =>
      request_run(sql, id, {
        mode: 'test',
        history: null,
        expected_script_revision: 1,
        principal: OWNER,
        now: clock.nowUnix(),
      }),
    );
  const a = enqueue(first.id),
    b = enqueue(second.id),
    blocked = enqueue(first.id);
  const dispatcher = new SourceDispatcher({ context, runtime });
  dispatcher.start();
  expect(dispatcher.poll_once()).toEqual([a.id, b.id]);
  await turn();
  expect(pending.size).toBe(2);
  expect(dispatcher.poll_once()).toEqual([]);
  expect(database.read((sql) => read_run(sql, blocked.id)).status).toBe('pending');
  pending.get(a.id)!(result());
  await turn();
  expect(database.read((sql) => read_run(sql, a.id)).status).toBe('succeeded');
  dispatcher.poll_once();
  await turn();
  await dispatcher.stop({ deadline: performance.now() / 1000 + 5 });
  expect(database.read((sql) => read_run(sql, b.id)).status).toBe('interrupted');
  expect(database.read((sql) => read_run(sql, blocked.id)).status).toBe('interrupted');
  // A runtime that ignores cancellation reaches the same shared deadline; the lifecycle retains
  // ownership on this failure, so its final write remains legal.
  const late = enqueue(first.id);
  let finishLate!: (value: RunResult) => void;
  const uncooperative = new SourceDispatcher({
    context,
    runtime: {
      execute: () =>
        new Promise<RunResult>((resolve) => {
          finishLate = resolve;
        }),
      cancel() {},
    },
  });
  uncooperative.start();
  uncooperative.poll_once();
  await turn();
  let settled = false;
  try {
    await expect(uncooperative.stop({ deadline: performance.now() / 1000 })).rejects.toBeInstanceOf(
      ShutdownDeadlineExceeded,
    );
    const actual = uncooperative.settled().then(() => {
      settled = true;
    });
    await turn();
    expect(settled).toBe(false);
    expect(owned).toBe(true);
    expect(database.read((sql) => read_run(sql, late.id)).status).toBe('running');
    finishLate(result(true));
    await actual;
    expect(database.read((sql) => read_run(sql, late.id)).status).toBe('interrupted');
  } finally {
    finishLate(result(true));
    await uncooperative.settled();
  }
  owned = false;
  await turn();
});

test('a new dispatcher interrupts an abandoned run before it admits another execution', async () => {
  const database = fixture();
  const clock = new TestClock('2027-01-01T08:30:00+14:00');
  const source = scripted_source(database, 'abandoned', clock.nowUnix());
  const run = database.write((sql) =>
    request_run(sql, source.id, {
      mode: 'test',
      history: null,
      expected_script_revision: 1,
      principal: OWNER,
      now: clock.nowUnix(),
    }),
  );
  database.write((sql) => claim_run(sql, run.id, { now: clock.nowUnix() }));
  const dispatcher = new SourceDispatcher({
    context: {
      database,
      clock,
      changes: new ChangeSignal(),
      config: loadConfig('/missing-unit13-config', {
        REGULAR_STAFF_DB_PATH: fixture_path(database),
        REGULAR_STAFF_TEST_MODE: '1',
      }),
      saved_keys: saved_keys_at(database, fixture_path(database)),
      assert_database_owned() {},
    },
    runtime: {
      execute: async () => {
        throw new Error('no abandoned execution');
      },
      cancel() {},
    },
  });
  dispatcher.start();
  expect(database.read((sql) => read_run(sql, run.id)).status).toBe('interrupted');
  await dispatcher.stop({ deadline: performance.now() / 1000 + 5 });
});

test('source clock is off by default and shares dispatcher ownership and the stop deadline', async () => {
  const database = fixture();
  const context: OwnedAreaContext = {
    database,
    changes: new ChangeSignal(),
    clock: new TestClock('2027-01-01T08:30:00+14:00'),
    config: loadConfig('/missing-unit13-config', {
      REGULAR_STAFF_DB_PATH: fixture_path(database),
      REGULAR_STAFF_TEST_MODE: '0',
      REGULAR_STAFF_DISPATCH_ENABLED: 'true',
    }),
    saved_keys: saved_keys_at(database, fixture_path(database)),
    assert_database_owned() {},
  };
  const start = vi.spyOn(SourceScheduleLoop.prototype, 'start');
  const stop = vi.spyOn(SourceScheduleLoop.prototype, 'stop');
  try {
    const deadline = performance.now() / 1000 + 5;
    for (const options of [
      { dispatcher_owned: true },
      { dispatcher_owned: false, areaLoops: { measureSources: true } },
    ]) {
      const inert = compose_background_services(context, options);
      await inert.start();
      await inert.close({ deadline });
    }
    expect(start).not.toHaveBeenCalled();
    const still_counts = vi.fn(async () => null);
    database.write((tx) =>
      due(
        tx,
        'visit',
        { kind: 'event', id: 'visit' },
        { kind: 'person', id: 'sam' },
        context.clock.nowUnix(),
      ),
    );
    const admitted = compose_background_services(context, {
      dispatcher_owned: true,
      areaLoops: {
        measureSources: true,
        reminderParts: new Map([['event', { still_counts, went_out: () => null }]]),
      },
    });
    // Exercise the real server composition. A failed source cannot starve the next participant.
    const now = context.clock.nowUnix();
    database.write((tx) =>
      save(
        tx,
        CHIEF,
        'Orchard',
        { note: 'Check pears', daily: true, times: ['18:30'], zone: 'UTC' },
        now - 60,
        false,
      ),
    );
    const broken = new Error('source poll failed');
    const source = vi
      .spyOn(SourceScheduleParticipant.prototype, 'poll')
      .mockImplementationOnce(() => {
        throw broken;
      });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await admitted.start();
      expect(start).toHaveBeenCalledTimes(1);
      // The server schedules its first tick immediately on startup.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(database.read((sql) => schedule(sql, CHIEF, 'Orchard')).last_at).toBe(now);
      expect(still_counts).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(expect.any(String), broken);
    } finally {
      log.mockRestore();
      source.mockRestore();
      await admitted.close({ deadline });
    }
    expect(stop).toHaveBeenCalledWith({ deadline });
  } finally {
    start.mockRestore();
    stop.mockRestore();
  }
});
