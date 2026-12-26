import { expect, test, vi } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import {
  BackendPermissionAsk,
  type ChangedAccess,
  PermissionAskRaised,
  RetainedBackendRun,
} from '../conversation/backends/contracts.ts';
import {
  for_every_built_in_backend,
  registry_of_factories,
  scripted_instance_controls,
} from '../drivers/testing/registry.ts';
import {
  DangerousModeReleasedEventPayload,
  PermissionAnsweredEventPayload,
  PermissionAskedEventPayload,
  PermissionAskOption,
} from '../conversation/events.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { row_body } from '../conversation/views/logic/bodies.ts';
import { current_attention } from '../conversation/publication/attention.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';

const allow = new PermissionAskOption({
  option_id: 'allow',
  label: 'Allow once',
  option_kind: 'allow_once',
});
const deny = new PermissionAskOption({
  option_id: 'deny',
  label: 'Deny once',
  option_kind: 'reject_once',
});

// Distinct gap: no test answered an ask without a person. Reuse the scripted-child core fixture,
// whose asks and answers cross the same core path as every backend's, local or remote.
// `next` holds the switch's next reads, so a test can turn it off between two of them.
async function conversation(dangerous_mode: { on: boolean; next?: boolean[]; starts?: boolean[] }) {
  let producer: SignalPublicationCoordinator | undefined;
  const f = setup({
    database: { commitSteps: [(tx) => producer?.finalize_signal(tx)] },
    binds_session_cursor: true,
    core: {
      dangerous_mode: () => dangerous_mode.next?.shift() ?? dangerous_mode.on,
      access_at_start: () => ({ free: dangerous_mode.starts?.shift() ?? dangerous_mode.on }),
      save_attempt: (id, work, mutations) => producer!.save_attempt(id, work, mutations),
    },
  });
  /** Each published answer to "does this wait on the User?". */
  const published: boolean[] = [];
  producer = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
    published: (_tx, _id, attention) => published.push(attention.awaiting_answer),
  });
  producer.bind_runtime((id) => f.core.runtime_turn(id));
  producer.initialize();
  await f.start();
  await f.send();
  const child = await f.child;
  const raise = async (ask_id: string, options: Partial<BackendPermissionAsk> = {}) => {
    await child.emit(
      new PermissionAskRaised({
        ask: new BackendPermissionAsk({
          ask_id,
          title: ask_id,
          detail: null,
          options: [allow, deny],
          ...options,
        }),
      }),
    );
    await child.flush_events();
  };
  const rows = <T extends ConversationEventPayload>(type: new (...args: never[]) => T): T[] =>
    f.store
      .read_events_after('core', 0)
      .map((row) => row.payload)
      .filter((payload): payload is T => payload instanceof type);
  const pending_ask = () =>
    f.database.read((sql) => current_attention(sql, ['core']).get('core')!.awaiting_answer);
  const waiting = () => [...f.core.runtime_turn('core')!.pending_permission_ask_ids];
  const answer_calls = async () =>
    (await child.inspect()).calls
      .filter((call) => call.command === 'answer_permission_ask')
      .map((call) => call.arguments?.option_id);
  return { f, child, raise, rows, pending_ask, published, waiting, answer_calls };
}

test('Dangerous mode allows an ask at once; a failed or switched-off answer and the next ask wait; agents restart', async () => {
  const dangerous_mode: { on: boolean; next?: boolean[]; starts?: boolean[] } = { on: true };
  const { f, child, raise, rows, pending_ask, published, waiting, answer_calls } =
    await conversation(dangerous_mode);
  await child.configure('answer_permission_ask', { barrier: 'answer' });
  await raise('first');
  await child.wait_for_barrier('answer');
  expect(rows(PermissionAskedEventPayload).map((ask) => ask.dangerous_mode_option_id)).toEqual([
    'allow',
  ]);
  expect(pending_ask()).toBe(false);
  // A hung agent must not hold the switch's route; an answer that misses the bound counts as sent
  // and is not given back.
  dangerous_mode.on = false;
  let settled = false;
  const settling = f.core.apply_program_access(0.3).then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(settled).toBe(false);
  await settling;
  expect(rows(DangerousModeReleasedEventPayload)).toEqual([]);
  expect(rows(PermissionAnsweredEventPayload)).toEqual([]);
  await child.release('answer');
  await vi.waitFor(() =>
    expect(rows(PermissionAnsweredEventPayload)).toMatchObject([
      { option_id: 'allow', fate: 'applied', answered_by: 'dangerous_mode' },
    ]),
  );
  dangerous_mode.on = true;
  const [asked] = rows(PermissionAskedEventPayload);
  const [answered] = rows(PermissionAnsweredEventPayload);
  expect(row_body(asked!, { created_at: 0, settlement: answered! })).toMatchObject({
    state: 'answered',
    answered_option_label: 'Allow once',
    answered_by_dangerous_mode: true,
  });

  await child.configure('answer_permission_ask', {
    error: { name: 'PermissionAnswerWriteFailed', message: 'The agent refused the answer.' },
  });
  await raise('failed');
  await vi.waitFor(() => expect(rows(DangerousModeReleasedEventPayload)).toHaveLength(1));
  expect(waiting()).toHaveLength(1);
  expect(pending_ask()).toBe(true);
  await child.configure('answer_permission_ask', {});
  expect(await f.core.answer_permission_ask('core', waiting()[0]!, 'deny')).toBe('applied');
  expect(pending_ask()).toBe(false);

  dangerous_mode.on = false;
  dangerous_mode.next = [true];
  await raise('claimed');
  expect(rows(PermissionAskedEventPayload).at(-1)!.dangerous_mode_option_id).toBe('allow');
  await vi.waitFor(() => expect(rows(DangerousModeReleasedEventPayload)).toHaveLength(2));
  expect(waiting()).toHaveLength(1);
  expect(pending_ask()).toBe(true);
  expect(await answer_calls()).toEqual(['allow', 'allow', 'deny']);

  await raise('second');
  await f.core.wait_until_quiescent();
  expect(rows(PermissionAskedEventPayload).at(-1)!.dangerous_mode_option_id).toBeNull();
  expect(waiting()).toHaveLength(2);
  expect(rows(PermissionAnsweredEventPayload)).toHaveLength(2);
  expect(await answer_calls()).toEqual(['allow', 'allow', 'deny']);

  // The switch goes on while both asks wait on people, and the agent refuses both answers. Each ask
  // stayed open all the time: a close and a new opening would send a second alert for it.
  for (const _ of waiting())
    await child.configure('answer_permission_ask', {
      error: { name: 'PermissionAnswerWriteFailed', message: 'The agent refused the answer.' },
    });
  published.length = 0;
  dangerous_mode.on = true;
  await f.core.apply_program_access();
  expect(await answer_calls()).toEqual(['allow', 'allow', 'deny', 'allow', 'allow']);
  expect(waiting()).toHaveLength(2);
  expect(pending_ask()).toBe(true);
  expect(published).not.toContain(false);
  dangerous_mode.on = false;

  // Letta Code and MastraCode fix their access when their child starts, so a change
  // needs a fresh child.
  scripted_instance_controls(
    f.core.options.backend_registry,
    f.core.conversations.get('core')!.record.backend_key,
  ).capabilities.sessions.fixesAccessAtStart = true;
  const started = async (index: number) =>
    (await f.children[index]!.inspect()).calls.find((call) => call.command === 'start')
      ?.arguments as { resolved_start: { dangerous_mode: boolean } };
  expect((await started(0)).resolved_start.dangerous_mode).toBe(true);
  await child.finish();
  await f.core.wait_until_quiescent();
  // The next message goes to a child with the access of now.
  const { conversations } = f.core;
  f.core.discard_child(conversations.get('core')!, conversations.get('core')!.child!);
  await f.core.wait_until_quiescent();
  dangerous_mode.starts = [true];
  await f.send('two', 'two');
  await vi.waitFor(() => expect(f.children).toHaveLength(3));
  expect((await started(2)).resolved_start.dangerous_mode).toBe(false);
  await vi.waitFor(async () =>
    expect((await f.children[2]!.inspect()).delivered_text.join('')).toContain('two'),
  );

  // Claude Code takes a change at once, also while it works, and keeps its process.
  Object.assign(
    scripted_instance_controls(
      f.core.options.backend_registry,
      f.core.conversations.get('core')!.record.backend_key,
    ).capabilities.sessions,
    { changesAccessWhileRunning: true },
  );
  const change_access = vi.fn(async (_access: ChangedAccess) => {});
  const running = f.core.conversations.get('core')!.child!;
  Object.assign(running, { change_access });
  dangerous_mode.on = true;
  const program = f.core.conversations.get('core')!.record.backend_key;
  change_access.mockRejectedValueOnce(new Error('no answer'));
  expect(await f.core.apply_program_access()).toEqual({ [program]: 1 });
  expect(await f.core.apply_program_access()).toEqual({});
  await f.core.apply_program_access();
  dangerous_mode.on = false;
  await f.core.apply_program_access();
  expect(change_access.mock.calls).toEqual([
    [{ dangerous_mode: true }],
    [{ dangerous_mode: true }],
    [{ dangerous_mode: false }],
  ]);

  // Risk: a change without an answer can still arrive. Gap: no test went back to the first choice.
  change_access.mockClear();
  change_access.mockRejectedValueOnce(new Error('no answer'));
  dangerous_mode.on = true;
  expect(await f.core.apply_program_access()).toEqual({ [program]: 1 });
  dangerous_mode.on = false;
  expect(await f.core.apply_program_access()).toEqual({});
  expect(change_access.mock.calls).toEqual([
    [{ dangerous_mode: true }],
    [{ dangerous_mode: false }],
  ]);

  // Two changes run at the same time, and the first answer comes last.
  change_access.mockClear();
  const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  for (const { promise } of answers) change_access.mockReturnValueOnce(promise);
  dangerous_mode.on = true;
  const first_change = f.core.apply_program_access();
  await vi.waitFor(() => expect(change_access).toHaveBeenCalledTimes(1));
  dangerous_mode.on = false;
  const second_change = f.core.apply_program_access();
  await vi.waitFor(() => expect(change_access).toHaveBeenCalledTimes(2));
  answers[1]!.resolve();
  expect(await second_change).toEqual({});
  answers[0]!.resolve();
  expect(await first_change).toEqual({});
  dangerous_mode.on = true;
  await f.core.apply_program_access();
  expect(change_access.mock.calls).toEqual([
    [{ dangerous_mode: true }],
    [{ dangerous_mode: false }],
    [{ dangerous_mode: true }],
  ]);

  // The choice changes while a message waits for the agent to take the one before.
  await f.children[2]!.finish();
  await f.core.wait_until_quiescent();
  change_access.mockClear();
  const answer = Promise.withResolvers<void>();
  change_access.mockReturnValueOnce(answer.promise);
  dangerous_mode.on = false;
  const sent = f.send('three', 'three');
  await vi.waitFor(() => expect(change_access).toHaveBeenCalledTimes(1));
  dangerous_mode.on = true;
  answer.resolve();
  await sent;
  await vi.waitFor(async () =>
    expect((await f.children[2]!.inspect()).delivered_text.join('')).toContain('three'),
  );
  expect(change_access.mock.calls).toEqual([
    [{ dangerous_mode: false }],
    [{ dangerous_mode: true }],
  ]);
  expect(f.core.conversations.get('core')!.child).toBe(running);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

// Risk: an ACP agent that does not say what it will touch offers a person its allow choice.
test('a withheld allow choice is refused to people, and an ask with a time limit closes with a no', async () => {
  const dangerous_mode = { on: false };
  const { f, child, raise, rows } = await conversation(dangerous_mode);
  await raise('untargeted', {
    detail: 'The backend did not specify a target.',
    options: [deny],
    withheld_options: [allow],
  });
  await f.core.wait_until_quiescent();
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  expect(await f.core.answer_permission_ask('core', ask!, 'allow')).toBe('refused');
  expect(rows(PermissionAnsweredEventPayload)).toEqual([]);

  dangerous_mode.on = true;
  await f.core.apply_program_access();
  expect(rows(PermissionAnsweredEventPayload)).toMatchObject([
    { ask_id: ask, option_id: 'allow', fate: 'applied', answered_by: 'dangerous_mode' },
  ]);
  expect(
    (await child.inspect()).calls
      .filter((call) => call.command === 'answer_permission_ask')
      .map((call) => call.arguments?.option_id),
  ).toEqual(['allow']);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });

  // Risk: the agent already took silence as a no, and the card still offers a yes that does nothing.
  const limited = await conversation({ on: false });
  Object.assign(
    scripted_instance_controls(
      limited.f.core.options.backend_registry,
      limited.f.core.conversations.get('core')!.record.backend_key,
    ).capabilities.turns,
    { permissionAskLimitSeconds: 5.3 },
  );
  await limited.raise('silent');
  await vi.waitFor(() => expect(limited.rows(PermissionAnsweredEventPayload)).toHaveLength(1));
  expect(limited.waiting()).toEqual([]);
  expect(await limited.answer_calls()).toEqual(['deny']);
  const silent = limited.rows(PermissionAnsweredEventPayload)[0]!;
  expect(silent).toMatchObject({ option_id: 'deny', answered_by: 'time_limit' });
  expect(
    row_body(limited.rows(PermissionAskedEventPayload).at(-1)!, {
      created_at: 0,
      settlement: silent,
    }),
  ).toMatchObject({ state: 'answered', answered_by_time_limit: true });
  await limited.f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

// Risk: the choice changes, or the time of the agent ends, while the home is off, and the ask of
// the agent that went on waits for ever. Gap: every other test settles asks without a restart.
test.each([
  { name: 'Dangerous mode on now', before: false, now: true, limit: null, answered: ['allow'] },
  {
    name: 'Dangerous mode off now',
    before: true,
    now: false,
    limit: null,
    answered: [],
    released: 1,
  },
  { name: 'the time limit passed', before: false, now: false, limit: 60, answered: ['deny'] },
  { name: 'Dangerous mode stays off', before: false, now: false, limit: null, answered: [] },
])('a restarted home settles a waiting ask: $name', async (c) => {
  const first = await conversation({ on: c.before });
  // The first home stops before its automatic answer.
  if (c.before)
    vi.spyOn(first.f.core, 'answer_permission_ask').mockReturnValue(new Promise(() => {}));
  await first.raise('waits');
  await vi.waitFor(() => expect(first.waiting()).toHaveLength(1));
  const answered: string[] = [];
  const child = {
    answer_permission_ask: async (_ask: string, option_id: string) => {
      answered.push(option_id);
      return 'saved';
    },
    detach: async () => {},
  };
  const remote = Object.assign(
    () => {
      throw new Error('No child starts after a restart');
    },
    {
      recover: () => child as never,
      retained_runs: () => [
        new RetainedBackendRun({
          reference: { conversation_id: 'core', executor_incarnation: 'machine', child_id: 'c' },
          turn: first.f.core.runtime_turn('core')!.token,
          delivery_uncertain: false,
          retirement_confirmed: false,
          incarnation_current: true,
        }),
      ],
    },
  );
  const restarted = setup({
    restart_of: first.f.database,
    core: {
      backend_registry: registry_of_factories(for_every_built_in_backend(() => remote)),
      // The question of a program with full access waits too, while Dangerous mode is off.
      access_at_start: () => ({ free: true }),
      dangerous_mode: () => c.now,
      unix_time_now: () => 160,
    },
  });
  const { backend_key } = restarted.core.conversations.get('core')!.record;
  if (c.limit !== null)
    Object.assign(
      scripted_instance_controls(restarted.core.options.backend_registry, backend_key).capabilities
        .turns,
      { permissionAskLimitSeconds: c.limit },
    );
  expect(restarted.core.runtime_turn('core')!.pending_permission_ask_ids.size).toBe(1);
  await restarted.core.settle_permission_asks_after_restart();
  await vi.waitFor(() => expect(answered).toEqual(c.answered));
  expect(first.rows(DangerousModeReleasedEventPayload)).toHaveLength(c.released ?? 0);
  expect(restarted.core.runtime_turn('core')!.pending_permission_ask_ids.size).toBe(
    c.answered.length === 0 ? 1 : 0,
  );
});
