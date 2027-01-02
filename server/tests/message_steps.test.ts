/**
 * What becomes of a message at each step from its acceptance to the end of its turn, through the
 * machine way. Gap: other tests prove one step with one kind of restart, or read the tables. These
 * read only the chat, the waiting list, the status and what reached the agent, so they hold for any
 * way to store a message.
 */
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { Database } from '../core/database/contracts.ts';
import {
  crash_after_answer,
  HandMachine,
  type Home,
  new_home_database,
  open_home,
  quiet,
} from './message_machine.ts';
import { crashed_copy, create, fixture_path, now, read } from './ticket_fixture.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import { PromptDeliveryQueued, PromptDeliveryRefused } from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { machine_lease_request, seed_machine_lease } from '../machines/fixture.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import type { WorkMoveSource } from '../work_moves/contracts.ts';
import { resume_moves_with_messages, run_operation } from '../work_moves/operations.ts';
import { move_work, type WorkMoveServices } from '../work_moves/service.ts';
import { RealClock } from '../core/clock.ts';
import { owner_send_outcome } from '../message_delivery/owner_sends.ts';
import { send_message } from '../message_delivery/service.ts';
import { start_ready_worker_step } from '../runtime/worker_step_start.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { begin_message_attempt, decode_message } from '../message_delivery/data/messages.ts';
import { settle_cancelled_steers } from '../conversation/runtime/interrupted_steers.ts';
import { take_waiting_messages } from '../message_delivery/data/moved_messages.ts';
import { resume_recipient_deliveries } from '../message_delivery/recovery.ts';
import {
  configure_conversation_start,
  conversation_link_lock,
  read_agent_conversation,
  reset_agent_conversation,
} from '../runtime/conversation_start.ts';

const CHIEF = { kind: 'chief', id: 'chief' } as const;
const until = <T>(read: () => T | Promise<T>) =>
  vi.waitFor(read, { timeout: 10_000, interval: 20 });
const PROMPT_ACCEPTED = {
  kind: 'prompt_accepted',
  composed_content_delivered: true,
  agent_acceptance_proven: true,
};
const STEER_ACCEPTED = { kind: 'steer_accepted', composed_content_delivered: true };
const NO_TURN = { kind: 'steer_refused', refusal_reason: 'backend_cannot_steer' };

interface Bench {
  readonly machine: HandMachine;
  database: Database;
  home: Home;
  /** End this home and open the next one. A crash loses all that was not saved. */
  restart(how: 'stop' | 'crash', from?: Database): Promise<void>;
  /** The machine takes commands until every message has its last state and no turn is open. */
  settle(): Promise<void>;
}
async function bench(body: (b: Bench) => Promise<void>, joined = true): Promise<void> {
  const database = new_home_database();
  const machine = new HandMachine();
  const b: Bench = {
    machine,
    database,
    home: await open_home(database, machine, joined),
    async restart(how, from) {
      const next = from ?? (how === 'crash' ? crashed_copy(b.database) : b.database);
      await b.home.close();
      b.database = next;
      b.home = await open_home(next, machine, b.home.joined());
    },
    async settle() {
      await until(async () => {
        await b.home.work();
        await b.home.end();
        expect([await b.home.waiting(), b.home.turn_is_open()]).toEqual([[], false]);
      });
    },
  };
  try {
    await body(b);
  } finally {
    await b.home.close().catch(() => {});
  }
}
/** One finished turn, so that the agent has a session. */
async function first_turn(b: Bench): Promise<void> {
  await b.home.send('hello');
  const prompt = await b.home.take('write_prompt');
  await b.home.answer(prompt, PROMPT_ACCEPTED);
  await b.home.end();
  await until(() => expect(b.home.chat()).toEqual(['hello delivered', 'turn completed']));
}
/** A turn that runs. */
async function running_turn(b: Bench): Promise<void> {
  await b.home.send('hello');
  const prompt = await b.home.take('write_prompt');
  await b.home.answer(prompt, PROMPT_ACCEPTED);
  await until(() => expect(b.home.status('hello')).toBe('delivered'));
}
/** Regular Staff adds its own note to the prompt of this message. The note ends with its prompt. */
function add_note(b: Bench, message_id: string): string {
  const note = 'worker_step_memory_notice_1';
  vi.spyOn(b.home.store, 'worker_step_memory_note').mockReturnValueOnce({
    after_sender_message_id: message_id,
    sender_message_id: note,
    text: 'Read your notes again',
    told_stages: { ticket_id: 'no_ticket', told: '[]' },
  });
  return note;
}
const with_id = (chat: readonly string[], id: string) =>
  chat.filter((row) => row.startsWith(id + ' '));

const STEPS: Record<string, (b: Bench, how: 'stop' | 'crash') => Promise<void>> = {
  async 'accepted, with the machine away'(b, how) {
    for (const mode of ['queue', 'steer', 'send_now'] as const)
      expect(await b.home.send(mode, mode)).toMatchObject({ fate: 'accepted' });
    await until(async () =>
      expect((await b.home.queue()).map((row) => row.sender_message_id)).toEqual([
        'queue',
        'steer',
        'send_now',
      ]),
    );
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 3600_000);
    await b.restart(how);
    expect(await b.home.waiting()).toEqual(['queue', 'steer', 'send_now']);
    expect(b.home.status('steer')).toBe('pending');
    await b.home.lease();
    await b.settle();
    clock.mockRestore();
    expect(b.machine.received.join()).toMatch(/^queue.*steer.*send_now$/s);
  },
  // A start does not restore the state of a closed run. The next use of its conversation does.
  async 'sent to a conversation whose run is closed'(b, how) {
    const close_run = async () => {
      const killed = b.home.core.kill('core');
      await b.home.prove_stop(await b.home.take('stop'));
      await killed;
      expect(b.home.open_runs()).toBe(0);
    };
    await first_turn(b);
    await close_run();
    await b.restart(how);
    expect(b.home.core.conversations.has('core')).toBe(false);
    expect(await b.home.waiting()).toEqual([]);
    await b.home.send('two');
    await b.home.answer(await b.home.take('write_prompt'), PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('two')).toBe('delivered'));
    // The new run is open, so this start restores it with its turn.
    await b.restart(how);
    expect(b.home.turn_is_open()).toBe(true);
    await b.home.end();
    await until(() => expect(b.home.turn_is_open()).toBe(false));
    await close_run();
    await b.restart(how);
    expect(b.home.core.conversations.has('core')).toBe(false);
    await b.home.send('three');
    await until(() => expect(b.home.commands('write_prompt')).toBe(3));
    await b.restart(how);
    expect(await b.home.waiting()).toEqual(['three']);
    await b.settle();
    await close_run();
    await b.restart(how);
    await b.home.send('four');
    await b.home.answer(await b.home.take('write_prompt'), PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('four')).toBe('delivered'));
    const stopped = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
    await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
    await stopped;
    expect(b.home.turn_is_open()).toBe(false);
    expect(b.machine.received).toEqual(['hello', 'two', 'three', 'four']);
  },
  async 'waiting behind a turn'(b, how) {
    await running_turn(b);
    await b.home.send('two');
    await b.home.send('three');
    await until(async () => expect(await b.home.queue()).toHaveLength(2));
    const shown = await b.home.queue();
    await b.restart(how);
    expect(await b.home.queue()).toEqual(shown);
    await b.home.end();
    await b.settle();
    expect(b.machine.received.join()).toMatch(/^hello,two.*three$/s);
  },
  async 'loading the saved session before the prompt'(b, how) {
    const start = await load_session(b);
    await b.restart(how);
    await quiet();
    expect(b.home.commands('write_prompt')).toBe(1);
    await b.home.accept(start);
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
  async 'given to the machine, and not fetched'(b, how) {
    await first_turn(b);
    await b.home.send('two');
    await until(() => expect(b.home.commands('write_prompt')).toBe(2));
    await b.restart(how);
    expect([await b.home.waiting(), b.home.status('two')]).toEqual([['two'], 'pending']);
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
  async 'fetched, and not answered'(b, how) {
    await first_turn(b);
    await b.home.send('two');
    const prompt = await b.home.take('write_prompt');
    await b.home.send('three');
    await b.restart(how);
    await quiet();
    expect([await b.home.waiting(), b.home.status('two')]).toEqual([['three', 'two'], 'pending']);
    await b.home.answer(prompt, PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('two')).toBe('delivered'));
    await b.home.end();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two', 'three']);
  },
  async 'fetched with a memory note, and not answered'(b, how) {
    await first_turn(b);
    const note = add_note(b, 'two');
    await b.home.send('two');
    const prompt = await b.home.take('write_prompt');
    await b.restart(how);
    await b.home.answer(prompt, PROMPT_ACCEPTED);
    await until(() => expect(with_id(b.home.chat(), note)).toEqual([`${note} delivered`]));
    await b.home.end();
    await b.settle();
    expect(b.machine.received.at(-1)).toMatch(/^two.*Read your notes again$/s);
  },
  async 'answered, and not settled'(b, how) {
    await first_turn(b);
    await b.home.send('two');
    const prompt = await b.home.take('write_prompt');
    const crashed = await crash_after_answer(b.home, b.database, () =>
      b.home.answer(prompt, PROMPT_ACCEPTED),
    );
    await b.restart(how, how === 'crash' ? crashed : undefined);
    await until(() => expect(b.home.status('two')).toBe('delivered'));
    await b.home.end();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
  // The home reads its open messages late, while a new agent still loads the saved session.
  async 'the agent loads, and a queued message goes out'(b, how) {
    await first_turn(b);
    await b.home.send('two');
    await until(() => expect(b.home.commands('write_prompt')).toBe(2));
    b.machine.replace();
    b.machine.loads_sessions = true;
    await b.restart(how);
    const start = await b.home.take('start');
    resume_recipient_deliveries(b.home.core);
    await quiet();
    await b.home.accept(start);
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
  async 'the agent loads, and a new message goes out'(b, how) {
    await first_turn(b);
    b.machine.replace();
    b.machine.loads_sessions = true;
    await b.restart(how);
    await b.home.send('two');
    const start = await b.home.take('start');
    // The recovery waits here until the message is delivered and its turn ended.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const lock = conversation_link_lock('agent:manager_chief').run(() => held);
    resume_recipient_deliveries(b.home.core);
    await b.home.accept(start);
    await b.settle();
    release();
    await lock;
    await quiet();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
  async 'refused by the agent'(b, how) {
    await first_turn(b);
    add_note(b, 'two');
    await b.home.send('two');
    const prompt = await b.home.take('write_prompt');
    await b.home.answer(
      prompt,
      { error_type: 'BackendPromptRejected', error_message: 'Too long' },
      'refused',
    );
    await until(() => expect(b.home.status('two')).toBe('refused'));
    await until(async () => expect(await b.home.waiting()).toEqual([]));
    await b.restart(how);
    await quiet();
    expect([await b.home.waiting(), b.home.status('two')]).toEqual([[], 'refused']);
    await b.home.send('three');
    await b.settle();
    expect(b.machine.received).toEqual(['hello', expect.stringMatching(/^two/), 'three']);
  },
  async 'a Steer, fetched and not answered'(b, how) {
    await running_turn(b);
    await b.home.send('into the turn', 'steer');
    const steer = await b.home.take('steer');
    await b.restart(how);
    await b.home.answer(steer, STEER_ACCEPTED);
    await until(() => expect(b.home.status('into the turn')).toBe('delivered'));
    await b.home.end();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'into the turn']);
  },
  async 'a Steer that the agent does not take'(b, how) {
    await running_turn(b);
    await b.home.send('into the turn', 'steer');
    const steer = await b.home.take('steer');
    await b.restart(how);
    await b.home.answer(steer, NO_TURN);
    await until(async () => expect(await b.home.queue()).toHaveLength(1));
    await b.home.end();
    await b.settle();
    // The agent refused the first try, so it reads the message one time.
    expect(b.machine.received).toEqual(['hello', 'into the turn', 'into the turn']);
  },
};
test.each(['stop', 'crash'] as const)(
  'a message is neither lost nor sent twice when the home restarts at any step: %s',
  async (how) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [step, run] of Object.entries(STEPS))
      await bench(async (b) => {
        await run(b, how);
        const chat = b.home.chat();
        const ids = [
          ...new Set(
            chat
              .filter((row) => !row.startsWith('turn '))
              .map((row) => row.split(' ').slice(0, -1).join(' ')),
          ),
        ];
        for (const id of ids) {
          expect(with_id(chat, id), `${step}: ${id}`).toHaveLength(1);
          // Nobody sent a memory note, so no sender can ask for its status.
          if (id.startsWith('worker_step_')) continue;
          expect(b.home.status(id), `${step}: ${id}`).toBe(with_id(chat, id)[0]!.split(' ').at(-1));
        }
        expect(await b.home.waiting(), step).toEqual([]);
      }, !step.includes('away')).catch((error: Error) => {
        error.message = `${step}: ${error.message}`;
        throw error;
      });
  },
  60_000,
);

// The agent works, and the User picks what a new message does. Each row starts in a running turn.
const BUSY: Record<string, (b: Bench) => Promise<void>> = {
  async 'Queue waits for the end of the turn'(b) {
    await b.home.send('two');
    await until(async () =>
      expect(await b.home.queue()).toMatchObject([
        { sender_message_id: 'two', queue_reason: 'requested', text: 'two' },
      ]),
    );
    expect([await b.home.fetch(), b.home.status('two')]).toEqual([[], 'pending']);
    await b.home.end();
    await b.settle();
    expect(b.home.chat()).toEqual([
      'hello delivered',
      'turn completed',
      'two delivered',
      'turn completed',
    ]);
  },
  async 'Steer goes into the turn'(b) {
    await b.home.send('two', 'steer');
    await b.home.answer(await b.home.take('steer'), STEER_ACCEPTED);
    await until(() => expect(b.home.status('two')).toBe('delivered'));
    await b.home.end();
    await b.settle();
    expect(b.home.chat()).toEqual(['hello delivered', 'two delivered', 'turn completed']);
  },
  async 'a refused Steer waits in its order'(b) {
    await b.home.send('two');
    await b.home.send('three', 'steer');
    await b.home.send('four');
    await b.home.answer(await b.home.take('steer'), NO_TURN);
    await until(async () =>
      expect(
        (await b.home.queue()).map((row) => [row.sender_message_id, row.queue_reason]),
      ).toEqual([
        ['two', 'requested'],
        ['three', 'steer_refused'],
        ['four', 'requested'],
      ]),
    );
    await b.home.end();
    await b.settle();
    expect(b.machine.received.at(-1)).toMatch(/^two.*three.*four$/s);
  },
  async 'a Steer with a lost answer waits and retries with the same ID'(b) {
    await b.home.send('two', 'steer');
    await b.home.answer(await b.home.take('steer'), { kind: 'steer_uncertain' });
    await until(async () =>
      expect((await b.home.queue()).map((row) => row.sender_message_id)).toEqual(['two']),
    );
    await b.home.send('three');
    await b.home.end();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two', 'two', 'three']);
    expect(b.home.status('two')).toBe('delivered');
  },
  async 'withdrawal and correction cancel a retry across a crash'(b) {
    for (const id of ['withdraw', 'correct']) {
      await b.home.send(id, 'steer');
      await b.home.answer(await b.home.take('steer'), { kind: 'steer_uncertain' });
      await until(async () => expect(await b.home.queue()).toHaveLength(1));
      expect(await b.home.core.discard_held_prompt('core', id, id === 'correct', 'edit')).toBe(
        true,
      );
    }
    await b.home.send('replacement');
    await b.restart('crash');
    await b.home.end();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'withdraw', 'correct', 'replacement']);
  },
  async 'Send now ends the turn and goes before the queue'(b) {
    await b.home.send('two');
    await b.home.send('now', 'send_now');
    await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'now', 'two']);
    expect(b.home.chat().slice(0, 3)).toEqual([
      'hello delivered',
      'turn interrupted',
      'now delivered',
    ]);
  },
  async 'Stop ends the turn, and the queue goes out'(b) {
    await b.home.send('two');
    const stopped = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
    await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
    await stopped;
    await b.settle();
    // The next Stop comes before the agent answers, and its one record gets the result.
    await b.home.send('three');
    const prompt = await b.home.take('write_prompt');
    const early = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
    await quiet(30);
    await b.home.answer(prompt, PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('three')).toBe('delivered'));
    // The Stop still owns the end of the turn, so Send now waits for it and asks for no second one.
    expect(b.home.core.conversations.get('core')!.phase).toBe('ending');
    await b.home.send('urgent', 'send_now');
    await quiet();
    await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
    await early;
    await b.settle();
    expect(b.home.commands('cancel_running_turn')).toBe(2);
    // The same, and the agent refuses the prompt.
    await b.home.send('four');
    const refused = await b.home.take('write_prompt');
    const without_turn = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
    await quiet(30);
    await b.home.answer(
      refused,
      { error_type: 'BackendPromptRejected', error_message: 'Too long' },
      'refused',
    );
    await without_turn;
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'two', 'three', 'urgent', 'four']);
    expect(b.home.chat()[1]).toBe('turn interrupted');
    expect(await b.home.cancellations()).toEqual(['succeeded', 'succeeded', 'succeeded']);
  },
  async 'a queued message goes in as a Steer, goes now, or is removed'(b) {
    for (const id of ['removed', 'steered', 'now', 'last']) await b.home.send(id);
    const held = async (id: string) =>
      (await b.home.queue()).find((row) => row.sender_message_id === id)!.held_prompt_id;
    expect(await b.home.core.discard_held_prompt('core', await held('removed'))).toBe(true);
    const steered = b.home.core.promote_held_prompt('core', await held('steered'), 'steer', {
      reason: 'held_prompt_promotion',
    });
    await b.home.answer(await b.home.take('steer'), STEER_ACCEPTED);
    await steered;
    void b.home.core.promote_held_prompt('core', await held('now'), 'send_now', {
      reason: 'held_prompt_promotion',
    });
    await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'steered', 'now', 'last']);
    expect(['removed', 'steered', 'now', 'last'].map((id) => b.home.status(id))).toEqual([
      'discarded',
      'delivered',
      'delivered',
      'delivered',
    ]);
  },
  async 'an unread Steer comes back before the queue, also with much work after its Stop'(b) {
    await b.home.send('unread', 'steer');
    const steer = await b.home.take('steer');
    await b.home.answer(steer, STEER_ACCEPTED);
    await until(() => expect(b.home.status('unread')).toBe('delivered'));
    await b.home.send('later');
    void b.home.core.interrupt('core', { reason: 'explicit_interrupt' }).catch(() => {});
    const cancel = await b.home.take('cancel_running_turn');
    // The start reads 100 commands at a time. The first 250 are of other work, the next of this agent.
    b.database.write((tx) => {
      for (let n = 0; n < 400; n++)
        tx.run(
          "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,command_json,state,created_at_ms,machine_id) SELECT ?,executor_incarnation,'read_model_list',CASE WHEN ?<150 THEN conversation_id END,'{}','finished',1,machine_id FROM executor_commands WHERE command_id=?",
          [`other-${n}`, n, cancel.command_id],
        );
    });
    const crashed = await crash_after_answer(b.home, b.database, () =>
      b.home.answer(cancel, { cancellation: 'published', unread_steers: [steer.command_id] }),
    );
    await b.restart('crash', crashed);
    // A person writes while home still searches.
    await b.home.send('newest');
    await b.settle();
    expect(b.machine.received.slice(2).join()).toMatch(/^unread.*later.*newest$/s);
  },
  async 'a Steer that the agent did not read comes back, also after a crash'(b) {
    for (const [id, crash] of [
      ['two', 'no'],
      ['three', 'after the answer'],
      ['four', 'after the first write of the return'],
    ] as const) {
      await b.home.send(id, 'steer');
      const steer = await b.home.take('steer');
      await b.home.answer(steer, STEER_ACCEPTED);
      await until(() => expect(b.home.status(id)).toBe('delivered'));
      void b.home.core.interrupt('core', { reason: 'explicit_interrupt' }).catch(() => {});
      const cancel = await b.home.take('cancel_running_turn');
      let returning: Database | undefined;
      if (crash === 'after the first write of the return') {
        const append = b.home.store.append_events.bind(b.home.store);
        vi.spyOn(b.home.store, 'append_events').mockImplementationOnce((...values) => {
          const rows = append(...values);
          returning = crashed_copy(b.database);
          return rows;
        });
      }
      const crashed = await crash_after_answer(b.home, b.database, () =>
        b.home.answer(cancel, { cancellation: 'published', unread_steers: [steer.command_id] }),
      );
      if (crash === 'after the answer') await b.restart('crash', crashed);
      if (crash === 'after the first write of the return') {
        await until(() => expect(returning).toBeDefined());
        await b.restart('crash', returning);
      }
      // It goes out again one time, and that turn runs for the next round.
      const again = await b.home.take('write_prompt');
      await b.home.answer(again, PROMPT_ACCEPTED);
      await until(() => expect(b.home.turn_is_open()).toBe(true));
    }
    await b.settle();
    expect(b.machine.received).toEqual([
      'hello',
      ...['two', 'two', 'three', 'three', 'four', 'four'],
    ]);
    expect(['two', 'three', 'four'].map((id) => b.home.status(id))).toEqual(
      Array(3).fill('delivered'),
    );
  },
  async 'an equal refusal of a notice shows one time'(b) {
    await b.home.end();
    const refuse = async (error_message: string) =>
      b.home.answer(
        await b.home.take('write_prompt'),
        { error_type: 'BackendPromptRejected', error_message },
        'refused',
      );
    const refused = async (id: string, send: Promise<unknown>, reason = 'No credit') => {
      await refuse(reason);
      await send;
      await until(async () => expect(await b.home.waiting()).toEqual([]));
      return b.home.chat().includes(`${id} refused`);
    };
    const shown = [
      await refused('notice 1', b.home.notice('notice 1', 'Review this')),
      await refused('notice 2', b.home.notice('notice 2', 'Review this')),
      await refused('other reason', b.home.notice('other reason', 'Review this'), 'Too long'),
      await refused('other words', b.home.notice('other words', 'Review that'), 'Too long'),
      await refused('mine 1', b.home.send('mine 1', 'queue', 'Go on')),
      await refused('mine 2', b.home.send('mine 2', 'queue', 'Go on')),
    ];
    expect(shown).toEqual([true, false, true, true, true, true]);
    // The first answer holds also for the refusal that the chat does not show.
    expect(await b.home.notice('notice 2', 'Review this')).toEqual({
      refusal_reason: 'backend_rejected_prompt',
    });
    expect(b.machine.received.filter((text) => text === 'Review this')).toHaveLength(3);
  },
  async 'a repeat of a send gets the first answer'(b) {
    const answers = await Promise.all([b.home.send('two'), b.home.send('two')]);
    expect(answers[1]).toEqual(answers[0]);
    await expect(b.home.send('two', 'queue', 'other words')).rejects.toThrow(
      'already names a different message',
    );
    expect(await b.home.waiting()).toEqual(['two']);
    await b.home.end();
    await b.settle();
    expect(await b.home.send('two')).toMatchObject({ fate: 'started' });
    await quiet();
    expect(b.machine.received).toEqual(['hello', 'two']);
  },
};
/**
 * The Boss moves while messages wait. One hand machine plays both places: the record names the
 * home first, and the conversations run where the hand machine is.
 */
function start_move(b: Bench, proof: () => Promise<WorkMoveSource> = async () => PROOF) {
  configure_conversation_start(b.database, {
    db_path: fixture_path(b.database),
    workspace_root: dirname(fixture_path(b.database)),
  });
  const services = {
    database: b.database,
    system: b.home.core,
    now: () => now,
    principal: OWNER,
    registry: {
      work_move_files_sent: async () => {},
      work_move_source: proof,
      begin_home_move: () => ({
        prepare: async () => {},
        finish: async () => ({ home: null, note: '' }),
        end: async () => {},
      }),
    },
  } as unknown as WorkMoveServices;
  const run = () =>
    working(
      b,
      move_work(services, { owner: { kind: 'chief' }, machine_id: ORIGINAL_MAC_MACHINE_ID }),
    );
  return {
    run() {
      b.database.write((tx) => {
        tx.run("UPDATE agents SET machine_id=? WHERE agent_key='manager_chief'", [HOME_MACHINE_ID]);
        seed_machine_lease(tx, HOME_MACHINE_ID);
        const lease = machine_lease_request();
        tx.run('UPDATE machine_presence SET last_lease_at_ms=?,identity_json=?,lease_json=?', [
          Number.MAX_SAFE_INTEGER,
          JSON.stringify(lease.identity),
          JSON.stringify(lease),
        ]);
      });
      return run();
    },
    /** What the start of the server does. */
    async resume() {
      for (const operation of resume_moves_with_messages(b.database))
        await working(b, run_operation(services, operation));
    },
  };
}
const PROOF = { published_branch: null, published_revision: null };
/** The machine does its work until this is done. */
async function working<T>(b: Bench, task: Promise<T>): Promise<T> {
  let done = false;
  void task.catch(() => {}).then(() => (done = true));
  await until(async () => {
    await b.home.work();
    expect(done).toBe(true);
  });
  return task;
}
const OPENER = expect.stringContaining('This is a fresh conversation');
const wait_in_order = async (b: Bench) => {
  for (const id of ['removed', 'two', 'three']) await b.home.send(id);
  const [first] = await b.home.queue();
  await b.home.core.discard_held_prompt('core', first!.held_prompt_id);
};
const TWO_THREE = expect.stringMatching(/^two[^]*three$/);
const MOVES: Record<string, (b: Bench) => Promise<void>> = {
  async 'the queue goes along, after the first message'(b) {
    await wait_in_order(b);
    const from_agent = { sender_label: 'Billing', sender: { kind: 'manager', id: 'm_1' } } as const;
    await b.home.core.send('core', text_message_content('four'), {
      ...from_agent,
      sender_message_id: 'four',
      mode: 'queue',
    });
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    expect(b.home.here()).not.toBe('core');
    expect(await b.home.waiting()).toEqual(['two', 'three', 'four']);
    await b.settle();
    expect(b.machine.received).toEqual([
      'hello',
      OPENER,
      expect.stringMatching(/^two[^]*three[^]*four$/),
    ]);
    expect(b.home.chat('core')).toEqual([
      'hello delivered',
      'removed discarded',
      'turn interrupted',
    ]);
    expect(['removed', 'two', 'three'].map((id) => b.home.status(id))).toEqual([
      'discarded',
      'delivered',
      'delivered',
    ]);
  },
  async 'a move that fails leaves the queue'(b) {
    await wait_in_order(b);
    const failed = async () => {
      throw new Error('not pushed');
    };
    expect(await start_move(b, failed).run()).toMatchObject({ moved: false });
    await b.settle();
    expect([b.home.here(), b.machine.received]).toEqual(['core', ['hello', TWO_THREE]]);
    // That move cut a turn, but the agent went on since. The next move quotes nothing old.
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    await b.settle();
    expect(b.machine.received.slice(2)).toEqual([OPENER]);
    expect(b.machine.received[2]).not.toContain('when the move stopped it');
  },
  async 'a prompt that no machine fetched goes along'(b) {
    await b.home.end();
    await until(() => expect(b.home.turn_is_open()).toBe(false));
    await b.home.send('two');
    await until(() => expect(b.home.commands('write_prompt')).toBe(2));
    await b.home.send('three');
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    await b.settle();
    expect(b.machine.received).toEqual(['hello', OPENER, TWO_THREE]);
  },
  async 'the server stops before the new machine is recorded'(b) {
    await wait_in_order(b);
    let copy!: Database;
    let taken = 0;
    await start_move(b, async () => {
      copy = crashed_copy(b.database);
      taken = b.machine.taken_through;
      return PROOF;
    }).run();
    // The machine saw nothing of what came after the copy.
    b.machine.taken_through = taken;
    b.machine.received.splice(1);
    await b.restart('crash', copy);
    await start_move(b).resume();
    await b.settle();
    expect([b.home.here(), b.machine.received]).toEqual(['core', ['hello', TWO_THREE]]);
  },
  ...Object.fromEntries(
    (['start_conversation', 'send'] as const).map((step) => [
      `the server stops after the record, before ${step}`,
      async (b: Bench) => {
        await wait_in_order(b);
        let copy: Database | undefined;
        vi.spyOn(b.home.core, step).mockImplementationOnce(async () => {
          copy = crashed_copy(b.database);
          throw new Error('The server stopped.');
        });
        expect(await start_move(b).run()).toMatchObject({
          moved: true,
          error: 'The server stopped.',
        });
        await b.restart('crash', copy);
        await quiet();
        expect(b.machine.received).toEqual(['hello']);
        // Another stop right after the start of the server changes nothing.
        await b.restart('crash');
        await start_move(b).resume();
        await b.settle();
        expect(b.machine.received).toEqual(['hello', OPENER, TWO_THREE]);
        await start_move(b).resume();
        await quiet();
        expect(b.machine.received).toHaveLength(3);
      },
    ]),
  ),
  async 'an agent that does not start leaves them in the queue'(b) {
    await wait_in_order(b);
    const start = b.home.core.start_conversation.bind(b.home.core);
    vi.spyOn(b.home.core, 'start_conversation').mockImplementationOnce(async (request) => {
      await start(request);
      vi.spyOn(b.home.core, 'send').mockResolvedValueOnce(
        new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
      );
    });
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: expect.any(String) });
    await quiet();
    expect(await b.home.waiting()).toEqual(['two', 'three']);
    // The next message of the person is then the first prompt.
    await b.home.send('again');
    await b.settle();
    expect(b.machine.received).toEqual(['hello', expect.stringMatching(/again$/), TWO_THREE]);
  },
  async 'from a lost machine, only what a person wrote and no machine fetched goes along'(b) {
    const takes = async (fetched: boolean) => {
      await b.home.end();
      await until(() => expect(b.home.turn_is_open()).toBe(false));
      const id = fetched ? 'fetched' : 'not fetched';
      const prompts = b.home.commands('write_prompt');
      await b.home.send(id);
      await until(() => expect(b.home.commands('write_prompt')).toBe(prompts + 1));
      if (fetched) await b.home.take('write_prompt');
      await b.home.core.send('core', text_message_content('mine'), {
        sender_label: 'Billing',
        sender: { kind: 'manager', id: 'm_1' },
        sender_message_id: `of an agent, ${id}`,
        mode: 'queue',
      });
      const copy = crashed_copy(b.database);
      const boss = { kind: 'chief', id: 'chief' } as const;
      return copy.write((tx) => {
        take_waiting_messages(tx, 'core', boss, { sent_by: 'owner' });
        return tx
          .all<{ message_id: string }>(
            'SELECT message_id FROM messages WHERE conversation_id IS NULL',
          )
          .map((row) => row.message_id);
      });
    };
    expect(await takes(false)).toEqual(['not fetched']);
    await b.home.answer(await b.home.take('write_prompt'), PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('not fetched')).toBe('delivered'));
    await b.home.end();
    await b.settle();
    expect(await takes(true)).toEqual([]);
    // A delivery that comes too late finds no row, so it sends and writes nothing.
    const { store } = b.home;
    b.database.write((tx) => take_waiting_messages(tx, 'core', { kind: 'chief', id: 'chief' }));
    const late = store.start_admission_database.read((sql) =>
      sql.get<{ payload: string }>('SELECT payload FROM messages WHERE conversation_id IS NULL'),
    )!;
    const count = () =>
      b.database.read((sql) => sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages')!.n);
    const before = count();
    expect(() =>
      begin_message_attempt(b.database, 'core', [
        b.database.read((sql) => decode_message(sql, 'core', late.payload)),
      ]),
    ).toThrow('moved to another conversation');
    expect(count()).toBe(before);
  },
  async 'a new message does not pass moved ones, also after a second move that fails'(b) {
    await wait_in_order(b);
    // The new machine is away for a moment, so the first message of the move waits too.
    const away = vi
      .spyOn(b.home.core, 'execution_refusal')
      .mockImplementation((id) => (id === 'core' ? null : new PlannerError('retry_later', 'Away')));
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    const moved_to = b.home.here();
    await b.home.send('four');
    expect(await b.home.waiting()).toHaveLength(4);
    const failed = async () => {
      throw new Error('not pushed');
    };
    // The stop of the second move drops that first message, and the agent stays with the queue.
    expect(await start_move(b, failed).run()).toMatchObject({ moved: false });
    expect([b.home.here(), b.machine.received]).toEqual([moved_to, ['hello']]);
    expect(await b.home.waiting()).toEqual([
      'two',
      'three',
      'four',
      expect.stringMatching(/^work-move:/),
    ]);
    away.mockRestore();
    b.home.core.schedule_drain(b.home.core.conversation_state(moved_to)!);
    await b.settle();
    expect(b.machine.received).toEqual([
      'hello',
      OPENER,
      expect.stringMatching(/^two[^]*three[^]*four$/),
    ]);
  },
  async 'a start that ends after the take-over sends and writes nothing'(b) {
    // This agent loads its saved session before the home writes the prompt.
    await b.home.end();
    await until(() => expect(b.home.turn_is_open()).toBe(false));
    b.machine.replace();
    b.machine.loads_sessions = true;
    await b.restart('stop');
    await b.home.send('two');
    const start = await b.home.take('start');
    b.database.write((tx) => take_waiting_messages(tx, 'core', { kind: 'chief', id: 'chief' }));
    await b.home.accept(start);
    await quiet();
    await b.home.work();
    expect(b.machine.received).toEqual(['hello']);
    expect(b.home.chat()).toEqual(['hello delivered', 'turn completed']);
    expect(b.home.status('two')).toBe('pending');
    expect(
      b.database.read((sql) => sql.all("SELECT 1 FROM messages WHERE message_id='two'")),
    ).toHaveLength(1);
  },
  async 'a message whose start is refused leaves the moved ones in sight'(b) {
    await wait_in_order(b);
    const { core } = b.home;
    vi.spyOn(core, 'start_conversation').mockRejectedValueOnce(new Error('No start.'));
    await start_move(b).run();
    vi.spyOn(core, 'send').mockResolvedValueOnce(
      new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
    );
    await b.home.send('refused');
    expect(b.home.here()).not.toBe('core');
    expect(await b.home.waiting()).toEqual(['two', 'three']);
    await start_move(b).resume();
    await start_move(b).resume();
    await b.settle();
    expect(b.machine.received).toEqual(['hello', OPENER, TWO_THREE]);
  },
  async 'a Steer that the old agent did not read goes along, and what it worked on is quoted'(b) {
    for (const id of ['unread', 'read']) {
      await b.home.send(id, 'steer');
      const steer = await b.home.take('steer');
      await b.home.answer(steer, STEER_ACCEPTED);
      await until(() => expect(b.home.status(id)).toBe('delivered'));
      if (id === 'unread') b.machine.unread_steers = [steer.command_id];
    }
    await b.home.send('two');
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    b.machine.unread_steers = [];
    await b.settle();
    const [, , , opener, rest] = b.machine.received;
    expect(opener).toMatch(
      /worked on this when the move stopped it[^]*hello[^]*read[^]*End of the messages/,
    );
    expect(opener).not.toContain('unread');
    expect(rest).toMatch(/^unread[^]*two$/);
    expect(b.machine.received).toHaveLength(5);
    // The next move cuts nothing, so its first message quotes nothing.
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    await b.settle();
    expect(b.machine.received.at(-1)).not.toContain('when the move stopped it');
  },
  async 'what one agent finished is no unfinished work of the next one'(b) {
    // The unread steer has turn 3 in the old conversation. The move then cuts turn 3 of the new one.
    for (const id of ['a', 'b']) {
      await b.home.end();
      await b.home.send(id);
      await b.home.answer(await b.home.take('write_prompt'), PROMPT_ACCEPTED);
      await until(() => expect(b.home.status(id)).toBe('delivered'));
    }
    await b.home.send('steer', 'steer');
    const steer = await b.home.take('steer');
    await b.home.answer(steer, STEER_ACCEPTED);
    await until(() => expect(b.home.status('steer')).toBe('delivered'));
    b.machine.unread_steers = [steer.command_id];
    await start_move(b).run();
    b.machine.unread_steers = [];
    await b.settle();
    expect(b.machine.received.at(-1)).toBe('steer');
    await b.home.send('later');
    await b.home.answer(await b.home.take('write_prompt'), PROMPT_ACCEPTED);
    await until(() => expect(b.home.status('later')).toBe('delivered'));
    await start_move(b).run();
    await b.settle();
    const opener = b.machine.received.at(-1)!;
    expect(opener).toMatch(/when the move stopped it[^]*later[^]*End of the messages/);
    expect(opener).not.toContain('steer');
  },
  async 'a quote goes on until an agent finished the turn that had it'(b) {
    const quotes = /when the move stopped it[^]*hello[^]*End of the messages/;
    const move = async () => {
      expect(await start_move(b).run()).toMatchObject({ moved: true });
      await until(async () => {
        await b.home.work();
        expect(b.machine.received.at(-1)).toContain('This is a fresh conversation');
      });
      return b.machine.received.at(-1);
    };
    expect(await move()).toMatch(quotes);
    // The wrong machine: the next move cuts the turn that had the quote.
    expect(await move()).toMatch(quotes);
    // The agent refuses the first message.
    b.machine.refuses_prompts = true;
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: expect.any(String) });
    b.machine.refuses_prompts = false;
    expect(b.machine.received).toHaveLength(4);
    // A machine process that ends before it answers leaves the first message uncertain.
    b.machine.silent_prompts = true;
    void start_move(b)
      .run()
      .catch(() => {});
    await until(() => expect(b.machine.received).toHaveLength(5));
    b.machine.silent_prompts = false;
    b.machine.replace();
    await b.restart('crash');
    await quiet();
    expect(await move()).toMatch(quotes);
    await b.settle();
    // This agent finished its turn, so the quote ends here.
    const last = await move();
    expect(last).not.toMatch(quotes);
  },
  async 'a steer that is named too late gets a visible end'(b) {
    const { core } = b.home;
    await b.home.send('late', 'steer');
    const steer = await b.home.take('steer');
    await b.home.answer(steer, STEER_ACCEPTED);
    await until(() => expect(b.home.status('late')).toBe('delivered'));
    const state = core.conversation_state('core')!;
    const failed = async () => {
      // The answer comes when the stop waits no more.
      expect([state.moving, state.stop_waits_for_steers]).toEqual([true, false]);
      await settle_cancelled_steers(core, { ...steer, command_id: 'late-answer' }, {
        result: { unread_steers: [steer.command_id] },
      } as never);
      throw new Error('not pushed');
    };
    expect(await start_move(b, failed).run()).toMatchObject({ moved: false });
    expect(await b.home.waiting()).toEqual([]);
    expect(b.home.status('late')).toBe('discarded');
    // The agent that stays starts again.
    await b.home.send('next');
    await b.settle();
    expect(b.machine.received).toEqual(['hello', 'late', 'next']);
  },
  async 'a queue behind a missing session waits after a failed move, and goes along with a move'(
    b,
  ) {
    b.machine.loads_sessions = true;
    await b.home.end();
    await until(() => expect(b.home.turn_is_open()).toBe(false));
    await b.home.close();
    b.database.write((tx) => tx.run('UPDATE conversations SET vendor_session_cursor=NULL'));
    b.machine.replace();
    await b.restart('stop');
    // The first one is refused with that reason, and the ones behind it wait.
    for (const id of ['refused', 'two', 'three']) await b.home.send(id);
    const holds = async () => {
      await b.home.work();
      await quiet();
      expect([await b.home.waiting(), b.machine.received]).toEqual([['two', 'three'], ['hello']]);
      expect(b.home.status('refused')).toBe('refused');
    };
    await holds();
    const failed = async () => {
      throw new Error('not pushed');
    };
    expect(await start_move(b, failed).run()).toMatchObject({ moved: false });
    await holds();
    // The next conversation needs no old session.
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    await b.settle();
    expect(b.machine.received).toEqual(['hello', OPENER, TWO_THREE]);
  },
  async 'a reset drops them as it drops a queue'(b) {
    await wait_in_order(b);
    vi.spyOn(b.home.core, 'start_conversation').mockRejectedValueOnce(new Error('No start.'));
    await start_move(b).run();
    await reset_agent_conversation(b.home.core, b.database, 'manager_chief');
    expect(['two', 'three'].map((id) => b.home.status(id))).toEqual(['discarded', 'discarded']);
    await start_move(b).resume();
    await quiet();
    expect(b.machine.received).toEqual(['hello']);
  },
  async 'a queue behind an unconfirmed Stop keeps its hold'(b) {
    b.machine.confirms_stops = true;
    await b.restart('stop');
    await wait_in_order(b);
    const stopped = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
    void stopped.catch(() => {});
    // The agent never answers this Stop.
    await b.home.take('cancel_running_turn');
    await b.restart('crash');
    await quiet();
    expect([await b.home.waiting(), b.machine.received]).toEqual([['two', 'three'], ['hello']]);
    expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
    await b.home.send('four');
    const held = ['two', 'three'];
    const rest = async (received: unknown[]) => {
      await until(async () => {
        await b.home.work();
        await b.home.end();
        expect([b.machine.received, b.home.turn_is_open()]).toEqual([received, false]);
      });
      await quiet();
      expect(
        (await b.home.queue()).map((row) => [row.sender_message_id, row.queue_reason]),
      ).toEqual(held.map((id) => [id, 'stop_unconfirmed']));
    };
    await rest(['hello', OPENER, 'four']);
    await b.restart('crash');
    await rest(['hello', OPENER, 'four']);
    // The phone sends Steer, the web can send both. Each releases one message only.
    for (const [id, mode] of [
      ['three', 'steer'],
      ['two', 'send_now'],
    ] as const) {
      held.splice(held.indexOf(id), 1);
      void b.home.core.promote_held_prompt(b.home.here(), id, mode, {
        reason: 'held_prompt_promotion',
      });
      await rest(['hello', OPENER, 'four', 'three', 'two'].slice(0, id === 'three' ? 4 : 5));
    }
  },
};
// A forced stop can close the run before the word of the agent about an earlier Stop comes. Gap: no
// other row ends the run between a Stop and its proof, so a queue that waits forever stayed unseen.
const late_proof = (proof: 'after a restart' | 'at a crash' | 'without a restart') =>
  async function (b: Bench) {
    b.machine.confirms_stops = true;
    await b.restart('stop');
    for (const id of ['two', 'three']) await b.home.send(id);
    void b.home.core.interrupt('core', { reason: 'explicit_interrupt' }).catch(() => {});
    const cancel = await b.home.take('cancel_running_turn');
    void b.home.core.force_stop('core', { reason: 'manager_archived' }).catch(() => {});
    const stop = await b.home.take('stop');
    expect(stop.arguments).toEqual({ kind: 'stop', ends_work: true });
    await b.home.prove_stop(stop);
    if (proof !== 'without a restart') await b.restart('crash');
    await quiet();
    expect([await b.home.waiting(), b.machine.received]).toEqual([['two', 'three'], ['hello']]);
    const answer = () => b.home.answer(cancel, { cancellation: 'published', unread_steers: [] });
    if (proof === 'at a crash')
      await b.restart('crash', await crash_after_answer(b.home, b.database, answer));
    else await answer();
    await b.settle();
    await b.restart('stop');
    await answer();
    await b.settle();
    await quiet();
    expect(b.machine.received).toEqual(['hello', TWO_THREE]);
    expect(['two', 'three'].map((id) => b.home.status(id))).toEqual(['delivered', 'delivered']);
  };
const LATE_PROOFS = {
  'the proof of a Stop comes after a forced stop and a restart': late_proof('after a restart'),
  'the proof of a Stop comes after a forced stop, at a crash': late_proof('at a crash'),
  'the proof of a Stop comes after a forced stop': late_proof('without a restart'),
};
/** An idle Manager, after a restart that updates its machine. */
async function updating_manager(b: Bench): Promise<void> {
  await b.home.end();
  await until(() => expect(b.home.turn_is_open()).toBe(false));
  b.database.write((tx) => {
    tx.run(
      "INSERT INTO managers(id,project_id,title,manager_backend,manager_model,manager_reasoning_effort,settled,sidebar_position,created_at,updated_at) VALUES('m_one','project_vylo','One','codex','sample-primary','high',0,0,1,1)",
    );
    tx.run("UPDATE agents SET agent_key='manager_m_one' WHERE conversation_id='core'");
    tx.run('UPDATE conversations SET identity_environment_variables=? WHERE conversation_id=?', [
      JSON.stringify([
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_one'],
      ]),
      'core',
    ]);
  });
  b.machine.finishes_update = true;
  b.machine.replace();
  await b.restart('stop');
}
/** The rows after the first turn. */
const later = (b: Bench) => b.home.chat().slice(2);
// Risk: a machine is connected but takes no Manager yet, and a message is refused for good. The
// other cases use The Boss, whose commands wait in the mailbox.
const UPDATES: Record<string, (b: Bench) => Promise<void>> = {
  async 'messages to a Manager wait while its machine finishes an update'(b) {
    await updating_manager(b);
    const send = (id: string, mode: 'queue' | 'send_now' | 'steer', owner = false) =>
      b.home.core.send('core', text_message_content(id), {
        sender_label: owner ? 'You' : 'Regular Staff',
        sender_message_id: id,
        mode,
        ...(owner ? { sender: OWNER } : {}),
      });
    const fates: unknown[] = [];
    fates.push(await b.home.notice('notice', 'notice'));
    fates.push(await send('wake', 'queue'));
    fates.push(await send('user now', 'send_now', true));
    fates.push(await send('user steer', 'steer', true));
    const all = ['notice', 'wake', 'user now', 'user steer'];
    expect([later(b), await b.home.waiting()]).toEqual([[], all]);
    for (const fate of fates) expect(fate).toBeInstanceOf(PromptDeliveryQueued);
    expect(
      b.database.read((sql) => conversation_machine_waiting_reason(sql, 'core', Date.now())),
    ).toMatch(/^Waiting for /);
    // A new home and one more report from the machine change nothing.
    await b.restart('crash');
    await b.home.lease();
    await quiet();
    expect([later(b), await b.home.waiting()]).toEqual([[], all]);

    b.machine.finishes_update = false;
    await b.home.lease();
    await b.settle();
    expect(b.machine.received.join('\n').match(/notice|wake|user now|user steer/g)).toEqual(all);
    expect(later(b).filter((row) => !row.startsWith('turn'))).toEqual(
      all.map((id) => `${id} delivered`),
    );
  },
  async 'the update starts between the check and the start of the agent'(b) {
    await updating_manager(b);
    vi.spyOn(b.home.core, 'execution_refusal').mockReturnValueOnce(null);
    await b.home.notice('one', 'one');
    await b.home.notice('two', 'two');
    expect([later(b), await b.home.waiting()]).toEqual([[], ['one', 'two']]);
    b.machine.finishes_update = false;
    await b.home.lease();
    await b.settle();
    expect(b.machine.received.join('\n').match(/one|two/g)).toEqual(['one', 'two']);
  },
};
test('each choice for a busy agent delivers the message one time and in its order', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const [choice, run] of Object.entries({ ...BUSY, ...MOVES, ...LATE_PROOFS, ...UPDATES }))
    await bench(async (b) => {
      await running_turn(b);
      await run(b);
    }).catch((error: Error) => {
      error.message = `${choice}: ${error.message}`;
      throw error;
    });
  // The home took back a child that still loads its saved session. No prompt left the home.
  for (const move of [true, false])
    await bench(async (b) => {
      await load_session(b);
      await b.restart('crash');
      await quiet();
      if (move) {
        expect(await start_move(b).run()).toMatchObject({ moved: true, error: null });
        expect(await b.home.waiting()).toEqual(['two']);
        await b.settle();
        expect(b.machine.received).toEqual(['hello', OPENER, 'two']);
        expect(b.home.status('two')).toBe('delivered');
      } else {
        await working(b, b.home.core.kill('core'));
        expect(b.machine.received).toEqual(['hello']);
        expect(b.home.status('two')).toBe('discarded');
      }
    });
}, 60_000);

// The agent process died while no turn ran, so it refuses the next prompt. Three rules had no test:
// a message that comes during its stop waits for one new agent, a stop that fails is tried again,
// and an agent that starts a turn itself takes its place after the end of the turn before it.
test('a dead agent is stopped and replaced one time, and no message passes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const stop_fails of [false, true])
    await bench(async (b) => {
      await running_turn(b);
      const stopped = b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
      await b.home.answer(await b.home.take('cancel_running_turn'), { unread_steers: [] });
      await stopped;
      await b.home.send('two');
      await b.home.answer(
        await b.home.take('write_prompt'),
        {
          error_type: 'NeedsRebind',
          error_message: 'The agent process ended',
          failed_child_recovery: true,
        },
        'refused',
      );
      const stop = await b.home.take('stop');
      await b.home.send('three');
      await b.home.send('four', 'steer');
      await until(async () => expect(await b.home.waiting()).toHaveLength(3));
      expect(await b.home.fetch()).toEqual([]);
      if (stop_fails) {
        await b.home.answer(stop, { error_type: 'OSError', error_message: 'busy' }, 'refused');
        await until(async () => {
          await b.home.core.sweep_idle_children();
          expect(b.home.commands('stop')).toBe(2);
        });
      } else await b.home.prove_stop(stop);
      await b.settle();
      expect(b.home.commands('start')).toBe(2);
      for (const id of ['two', 'three', 'four'])
        expect(b.home.status(id), `stop fails ${stop_fails}: ${id}`).not.toBe('pending');
      const read = b.machine.received.join();
      expect(read.lastIndexOf('two')).toBeLessThan(read.search(/three|four/));
      expect(read.match(/three|four/g)).toHaveLength(2);

      await b.home.send('five');
      const prompt = await b.home.take('write_prompt');
      await b.home.answer(prompt, PROMPT_ACCEPTED);
      await until(() => expect(b.home.status('five')).toBe('delivered'));
      await Promise.all([
        b.home.end(),
        b.home.event(prompt, 'agent_turn_started', { reason: 'Task done' }, null),
      ]);
      await b.home.send('six');
      await until(() => expect(b.home.chat().slice(-2)).toEqual(['turn completed', 'agent turn']));
      expect(await b.home.waiting()).toEqual(['six']);
    });
  // Both came during the write to the new agent. The home must leave that agent alone, and the
  // record of the kill gets its end.
  for (const then of ['the home stops', 'a kill'] as const)
    await bench(async (b) => {
      await first_turn(b);
      await b.home.send('two');
      await b.home.answer(
        await b.home.take('write_prompt'),
        { error_type: 'NeedsRebind', error_message: 'The agent process ended' },
        'refused',
      );
      await b.home.prove_stop(await b.home.take('stop'));
      const prompt = await b.home.take('write_prompt');
      if (then === 'a kill') {
        const killed = b.home.core.kill('core');
        await b.home.prove_stop(await b.home.take('stop'));
        await killed;
        await until(async () => expect(await b.home.cancellations(), then).toEqual(['succeeded']));
        return;
      }
      // Another request of the machine keeps its door open while the home stops.
      void b.home.hold_door(300);
      await b.restart('stop');
      expect(b.home.commands('stop'), then).toBe(1);
      await b.home.answer(prompt, PROMPT_ACCEPTED);
      await b.settle();
      expect(b.home.status('two'), then).toBe('delivered');
    });
}, 60_000);

async function load_session(b: Bench) {
  await first_turn(b);
  b.machine.replace();
  b.machine.loads_sessions = true;
  await b.restart('stop');
  await b.home.send('two');
  return b.home.take('start');
}
/** The machine process ends while it holds a prompt that has no answer. */
async function replace_machine(b: Bench): Promise<void> {
  b.machine.replace();
  await b.home.lease();
}
test('a replaced machine retries unconfirmed prompts and respects a Stop', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await bench(async (b) => {
    await load_session(b);
    await replace_machine(b);
    await b.settle();
    expect(b.home.status('two')).toBe('delivered');
    expect(b.machine.received).toEqual(['hello', 'two']);
  });
  // The home learns of the new process now, or only at its next start.
  for (const restart of [false, true])
    await bench(async (b) => {
      await first_turn(b);
      await b.home.send('never fetched');
      await until(() => expect(b.home.commands('write_prompt')).toBe(2));
      await b.home.send('next');
      b.machine.replace();
      const crashed = await crash_after_answer(b.home, b.database, () => b.home.lease());
      if (restart) {
        await b.restart('crash', crashed);
        await b.home.lease();
      }
      // Nobody sees a refusal, because the message still goes out.
      const prompt = await b.home.take('write_prompt');
      expect(b.home.chat()).toEqual(['hello delivered', 'turn completed']);
      expect(b.home.status('never fetched')).toBe('pending');
      // The home stops again before the new agent answers.
      await b.restart('crash');
      await b.home.answer(prompt, PROMPT_ACCEPTED);
      await b.settle();
      await b.home.send('last');
      await b.settle();
      expect(b.machine.received).toEqual([
        'hello',
        expect.stringMatching(/^never fetched.*next$/s),
        'last',
      ]);
      expect(b.home.chat()).toEqual([
        'hello delivered',
        'turn completed',
        'never fetched delivered',
        'next delivered',
        'turn completed',
        'last delivered',
        'turn completed',
      ]);
    });
  // The User stops a prompt that no agent has: it is given to the mailbox, its agent still loads,
  // or the reply that carries it is lost. No restart and no new process sends it later, and the
  // queue goes out.
  for (const step of ['in the mailbox', 'loading', 'reply lost'] as const)
    for (const restart of [false, true])
      for (const replace of [false, true]) {
        const loading = step === 'loading';
        const reply_lost = step === 'reply lost';
        // The same process fetches a lost reply again, and then its agent answers.
        if (reply_lost && !replace) continue;
        await bench(async (b) => {
          const row = `${step}, restart ${restart}, replace ${replace}`;
          await first_turn(b);
          if (loading) {
            b.machine.replace();
            b.machine.loads_sessions = true;
            await b.restart('stop');
          }
          add_note(b, 'stopped');
          await b.home.send('stopped');
          await until(() => expect(b.home.commands(loading ? 'start' : 'write_prompt')).toBe(2));
          const start = loading ? await b.home.take('start') : null;
          await b.home.send('next');
          if (reply_lost) await b.home.lose_reply();
          void b.home.core.interrupt('core', { reason: 'explicit_interrupt' }).catch(() => {});
          await quiet();
          expect(b.home.status('stopped'), row).toBe(reply_lost ? 'pending' : 'refused');
          if (!reply_lost) expect(await b.home.waiting(), row).toEqual(['next']);
          if (restart) await b.restart('crash');
          if (replace) await replace_machine(b);
          else if (start) await b.home.accept(start);
          await b.settle();
          expect(b.machine.received, row).toEqual(['hello', 'next']);
          expect(b.home.chat().slice(2), row).toEqual([
            'stopped refused',
            'next delivered',
            'turn completed',
          ]);
          // A Stop that waits for its answer while the home restarts has no proof of its result.
          expect(await b.home.cancellations(), row).toEqual([
            reply_lost && restart ? 'uncertain' : 'succeeded',
          ]);
          // The mailbox takes a stopped prompt back, so the next home does not doubt the agent.
          const prompts = b.home.commands('write_prompt');
          await b.home.send('stopped too');
          await until(() => expect(b.home.commands('write_prompt')).toBe(prompts + 1));
          await b.home.core.interrupt('core', { reason: 'explicit_interrupt' });
          await b.home.work();
          await quiet();
          await b.restart('crash');
          await b.home.send('last');
          await b.settle();
          expect(b.machine.received, row).toEqual(['hello', 'next', 'last']);
        }).catch((error: Error) => {
          error.message = `stop, ${step}, restart ${restart}, replace ${replace}: ${error.message}`;
          throw error;
        });
      }
  // The stopped prompt is the first one of its conversation. The next message still goes out there.
  await bench(async (b) => {
    configure_conversation_start(b.database, {
      db_path: fixture_path(b.database),
      workspace_root: dirname(fixture_path(b.database)),
    });
    b.database.write((tx) => tx.run('UPDATE agents SET conversation_id=NULL'));
    const linked = () => read_agent_conversation(b.database, 'manager_chief');
    await b.home.send('stopped');
    await until(() => expect(b.home.commands('write_prompt')).toBe(1));
    const started = linked()!;
    await b.home.send('next');
    await b.home.core.interrupt(started, { reason: 'explicit_interrupt' });
    await until(async () => {
      await b.home.work();
      expect([b.home.status('stopped'), b.home.status('next')]).toEqual(['refused', 'delivered']);
    });
    expect([linked(), b.machine.received]).toEqual([started, [expect.stringMatching(/next$/)]]);
  });
  // The stopped prompt opens a Worker's step. Its next message brings the opener with it, and both
  // get the same outcome.
  for (const then of ['the agent takes both', 'a restart and a refusal', 'a kill'] as const)
    await bench(async (b) => {
      configure_conversation_start(b.database, {
        db_path: fixture_path(b.database),
        workspace_root: dirname(fixture_path(b.database)),
      });
      const { id } = create(b.database);
      b.database.write((tx) => {
        tx.run('UPDATE tickets SET machine_id=?', [b.home.endpoint.machine_id]);
        tx.run("UPDATE ticket_step_attempts SET decision_notes='[]'");
      });
      void start_ready_worker_step(id, {
        connect_database: () => b.database,
        conversation_system: b.home.core,
        worker_type_registry: configured_worker_type_registry(),
        now: () => now,
      });
      await until(() => expect(b.home.commands('write_prompt')).toBe(1));
      const conversation_id = read(b.database, id).conversation_id!;
      await b.home.core.interrupt(conversation_id, { reason: 'explicit_interrupt' });
      await b.home.work();
      await quiet();
      const send = (text: string) =>
        void send_message(
          b.home.core,
          b.database,
          new RealClock(),
          { principal: OWNER, conversationId: null },
          { kind: 'ticket', id },
          text,
          'queue',
        ).catch(() => {});
      send('go on');
      const prompt = await b.home.take('write_prompt');
      if (then === 'a restart and a refusal') {
        await b.restart('crash');
        await b.home.answer(
          prompt,
          { error_type: 'BackendPromptRejected', error_message: 'Too long' },
          'refused',
        );
      } else if (then === 'a kill') {
        void b.home.core.kill(conversation_id).catch(() => {});
      } else await b.home.accept(prompt);
      const state = { 'a restart and a refusal': 'refused', 'a kill': 'discarded' }[then as string];
      await vi.waitFor(() =>
        expect(
          b.database.read((sql) => sql.all('SELECT state FROM messages')),
          then,
        ).toEqual(Array(2).fill({ state: state ?? 'delivered' })),
      );
      if (state !== undefined) return;
      await b.home.end();
      send('last');
      await b.home.take('write_prompt');
      expect(b.machine.received).toEqual([expect.stringMatching(/Work ticket .*go on$/s), 'last']);
    });
  // The saved session is lost, and a new agent has none of the history. The User hears the reason.
  await bench(async (b) => {
    await first_turn(b);
    await b.home.send('never fetched');
    await until(() => expect(b.home.commands('write_prompt')).toBe(2));
    b.machine.replace();
    const crashed = await crash_after_answer(b.home, b.database, () => b.home.lease());
    crashed.write((tx) => tx.run('UPDATE conversations SET vendor_session_cursor=NULL'));
    await b.restart('crash', crashed);
    await b.home.lease();
    await until(() => expect(b.home.status('never fetched')).toBe('refused'));
    await b.home.work();
    expect(b.machine.received).toEqual(['hello']);
    // Clients read the cause by type, and no turn stays open. The next message gets the same answer.
    await b.home.send('next');
    await until(() => expect(b.home.status('next')).toBe('refused'));
    for (const id of ['never fetched', 'next'])
      expect(owner_send_outcome(b.database, CHIEF, id)).toMatchObject({
        saved_session_missing: true,
      });
    await b.home.work();
    expect([b.machine.received, b.home.turn_is_open(), await b.home.waiting()]).toEqual([
      ['hello'],
      false,
      [],
    ]);
  });
  // The first prompt of a conversation has no session to lose. It goes out one time, and so does
  // the next one.
  for (const restart of [false, true])
    await bench(async (b) => {
      await b.home.send('first');
      await until(() => expect(b.home.commands('write_prompt')).toBe(1));
      b.machine.replace();
      const crashed = await crash_after_answer(b.home, b.database, () => b.home.lease());
      if (restart) {
        await b.restart('crash', crashed);
        await b.home.lease();
      }
      await b.settle();
      await b.home.send('second');
      await b.settle();
      expect(b.machine.received).toEqual(['first', 'second']);
      expect(b.home.chat()).toEqual([
        'first delivered',
        'turn completed',
        'second delivered',
        'turn completed',
      ]);
    });
  for (const restart of [true, false])
    for (const stop of ['none', 'before', 'after'] as const)
      await bench(async (b) => {
        const row = `restart ${restart}, stop ${stop}`;
        await first_turn(b);
        await b.home.send('unknown');
        await b.home.take('write_prompt');
        const press_stop = async () => {
          void b.home.core.interrupt('core', { reason: 'explicit_interrupt' }).catch(() => {});
          await quiet(30);
        };
        if (stop === 'before') await press_stop();
        if (restart) await b.restart('crash');
        if (stop === 'after') await press_stop();
        await replace_machine(b);
        await until(async () => {
          await b.home.work();
          expect(b.home.status('unknown'), row).toBe(stop === 'none' ? 'delivered' : 'discarded');
        });
        await b.home.send('next');
        await b.settle();
        expect(
          b.machine.received.filter((text) => text.endsWith('unknown')),
          row,
        ).toHaveLength(stop === 'none' ? 2 : 1);
        expect(with_id(b.home.chat(), 'unknown').at(-1), row).toBe(
          stop === 'none' ? 'unknown delivered' : 'unknown discarded',
        );
        expect([b.home.status('unknown'), b.home.status('next')], row).toEqual([
          stop === 'none' ? 'delivered' : 'discarded',
          'delivered',
        ]);
        expect(b.home.open_runs(), row).toBe(1);
        expect(await b.home.cancellations(), row).toEqual(stop === 'none' ? [] : ['uncertain']);
        const continued = b.machine.received.some((text) =>
          text.includes('Inspect the interrupted'),
        );
        expect(continued, row).toBe(false);
      });
}, 60_000);

// One lost reply does not prove that a persistent failure frees the queue.
test('a prompt that repeatedly loses its answer ends alone and releases the next message', async () => {
  const { read_page } = await import('../conversation/views/data/storage.ts');
  for (const kind of ['unknown', 'exit'])
    await bench(async (b) => {
      await first_turn(b);
      await b.home.send('bad');
      const attempts: number[] = [];
      for (let i = 0; i < 3; i++) {
        const cmd = await b.home.take('write_prompt');
        attempts.push(Date.now());
        expect(b.machine.received.at(-1)).toMatch(/bad$/);
        if (i === 0) await b.home.send('next');
        if (kind === 'exit') await replace_machine(b);
        else
          await b.home.answer(
            cmd,
            { error_type: 'PromptWriteFailed', error_message: 'lost' },
            'uncertain',
          );
      }
      await b.settle();
      expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(1000);
      expect(attempts[2]! - attempts[1]!).toBeGreaterThanOrEqual(4000);
      expect(owner_send_outcome(b.database, CHIEF, 'bad')).toMatchObject({
        outcome: 'refused',
        refusal_reason: 'write_to_backend_failed',
        reason:
          kind === 'exit'
            ? 'The machine process ended before it confirmed delivery.'
            : 'The agent did not confirm delivery after three attempts.',
      });
      expect(b.home.status('next')).toBe('delivered');
      expect(b.machine.received.filter((text) => text.includes('next'))).toHaveLength(1);
      expect(b.machine.received.filter((text) => text.endsWith('bad'))).toHaveLength(3);
      const rows = b.database.read((sql) =>
        read_page(sql, 'core', 'full').items.filter(
          (i) => i.kind === 'row' && i.row_kind === 'prompt_refused',
        ),
      );
      expect(rows).toHaveLength(1);
      await b.home.send('retry', 'queue', 'bad');
      await b.settle();
      expect(b.home.status('retry')).toBe('delivered');
    });
}, 45000);
