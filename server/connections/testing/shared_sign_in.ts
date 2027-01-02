/**
 * Risk: every agent of a home needs the same sign-in after an update. Then Review shows a row and
 * sends an alert for each of them, and each row hides a later question of its chat.
 */
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { connection_cards } from '../cards/data.ts';
import { create_connections } from '../compose.ts';
import { mark_restored, restore_is_settled, unsettled_restore_of_home } from '../restored.ts';
import { connection_paths } from '../vault.ts';
import type { Vault } from '../vault.ts';
import { create as create_key_request } from '../keys/requests/actions.ts';
import { InventedConnector } from './invented_connector.ts';
import type { ConnectionCard } from '../../shared/conversationView.ts';
import { ConversationStartRequest, PromptDeliveryStarted } from '../../conversation/contracts.ts';
import { ConversationHttpWriteScope } from '../../conversation/http/writes.ts';
import { SignalPublicationCoordinator } from '../../conversation/publication/coordinator.ts';
import type { PendingTurn } from '../../conversation/publication/questions.ts';
import { field_mutation } from '../../conversation/runtime/save_attempt.ts';
import { TestClock } from '../../core/clock.ts';
import { loadConfig } from '../../core/config.ts';
import { OWNER } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import { set_manager_settled } from '../../managers/data.ts';
import { manager_agent_key } from '../../managers/supervisors.ts';
import { createSignalNavigationRuntime } from '../../navigation/index.ts';
import { project } from '../../navigation/views/logic.ts';
import { record } from '../../navigation/views/review.ts';
import { read_review_queue, review_body } from '../../navigation/views/review_cards.ts';
import { capture_conversation_attention } from '../../notifications/attention.ts';
import { queue_deliveries, reconcile_attention } from '../../notifications/data.ts';
import type { NavigationRecord } from '../../shared/navigation.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import { apply } from '../../tickets/core/apply.ts';
import { add_work_attention } from '../../work_attention.ts';
import { setup } from '../../tests/conversation_core_fixture.ts';
import { advance, create, edit, manager, now, read } from '../../tests/ticket_fixture.ts';

const cleanups: (() => Promise<unknown>)[] = [];
const ADDRESS = 'https://orchard.example/mcp';
const ORCHARD = 'mcp:orchard.example';
const MEADOW = 'mcp:meadow.example';

/** Chats 1 to `chats` belong to Tickets, and one more chat to each Manager in `managers`. */
async function home(chats: number, managers = 0) {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  /** The rows after each commit, so a row that shows for a moment is seen too. */
  let history: string[][] = [];
  let watching = false;
  const f = setup({
    database: {
      commitSteps: [
        (tx) => producer?.finalize_signal(tx),
        (tx) => navigation?.navigationCommitStep(tx),
        (tx) => {
          if (!watching) return;
          const queue = read_review_queue(tx);
          history.push(queue.entries.flatMap(({ ask }) => (ask ? [ask.conversation_id] : [])));
        },
      ],
    },
  });
  const { database, core } = f;
  const sent = vi.spyOn(core, 'send').mockResolvedValue(new PromptDeliveryStarted());
  let time = now;
  const agents: { kind: 'ticket' | 'manager'; id: string }[] = [];
  for (let n = 1; n <= chats + managers; n++) {
    const conversation_id = `chat-${n}`;
    await core.start_conversation(
      new ConversationStartRequest({
        account_id: 'codex',
        conversation_id,
        model: 'model',
        workspace_folder: '/w',
      }),
    );
    if (n > chats) {
      const id = manager(database, `Manager ${n}`);
      agents.push({ kind: 'manager', id });
      database.write((tx) =>
        tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
          manager_agent_key(id),
          conversation_id,
        ]),
      );
      continue;
    }
    const { id } = create(database, { title: `Ticket ${n}` });
    agents.push({ kind: 'ticket', id });
    database.write((tx) =>
      apply(tx, 'conversation_started', id, {
        conversation_id,
        backend: 'codex',
        model: 'model',
        reasoning_effort: null,
        now,
      }),
    );
  }
  database.write((tx) =>
    tx.run("INSERT OR REPLACE INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)"),
  );
  const turns: Record<string, { turn: PendingTurn | null }> = {};
  const start = () => {
    producer = new SignalPublicationCoordinator({
      database,
      require_runtime_ownership: () => {},
      published: (tx, id, attention, before) =>
        capture_conversation_attention(tx, id, time, attention, before),
    });
    producer.bind_runtime((id) => turns[id]?.turn ?? null);
    producer.initialize();
    navigation = createSignalNavigationRuntime(producer);
    navigation.attach();
    database.write(reconcile_attention);
  };
  start();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: f.database_path,
  });
  config.db_path = `${f.database_path}.home/db.sqlite`;
  const operations = create_connections(
    {
      database,
      core,
      config,
      writes: new ConversationHttpWriteScope(),
      child_processes: new ChildProcesses(),
      saved_keys: saved_keys_at(database, config.db_path, 100),
      now: () => time,
    },
    {},
    (settings) => new InventedConnector(settings),
  );
  cleanups.push(() => operations.close({ deadline: monotonic_seconds() + 10 }));
  const { cards, accounts } = operations;
  const { directory } = connection_paths(config.db_path);
  const create_card = cards.create.bind(cards);
  let made = 0;
  // Each card has a lower ID than the card before it, the worst order for a choice by ID.
  vi.spyOn(cards, 'create').mockImplementation((tx, wanted, state) => {
    const { value } = create_card(tx, wanted, state);
    const card_id = `card-${String(999 - made++)}`;
    tx.run(
      "UPDATE connection_cards SET card_id=?,body=json_set(body,'$.card_id',?) WHERE card_id=?",
      [card_id, card_id, value],
    );
    const { event } = connection_cards.tables;
    return { value: card_id, payloads: [event(connection_cards.read(tx, card_id))] };
  });
  const chat = (n: number) => `chat-${n}`;
  const ctx = (n: number): RequestContext => ({
    principal: agents[n - 1]!,
    conversationId: chat(n),
  });
  /** The chats that alerted since the last look, as the background pass of the home decides it. */
  const alerts = () => {
    const allowed: NonNullable<Parameters<typeof queue_deliveries>[2]> = [];
    database.write((tx) => queue_deliveries(tx, time, allowed));
    return allowed
      .filter(({ edge }) => edge.notification_type === 'awaiting_answer')
      .map(({ edge }) => agents.findIndex(({ id }) => id === edge.subject_id) + 1);
  };
  /** Each card of Review that asks: the chat, and the question that it shows. */
  const rows = (): [number, string | undefined][] =>
    database.read((sql) => {
      const queue = read_review_queue(sql);
      if (!queue.available) throw new Error('Review is unavailable');
      expect(review_body(sql).total).toBe(queue.entries.length);
      return queue.entries.flatMap(({ cards }) =>
        cards.flatMap((card): [number, string | undefined][] => {
          if (card.kind !== 'ask') return [];
          const { conversation_id, ask_kind, pending_ask } = card;
          return [
            [
              Number(conversation_id.slice('chat-'.length)),
              pending_ask?.kind === 'connection_card' ? pending_ask.card.card.type : ask_kind,
            ],
          ];
        }),
      );
    });
  const connect = () =>
    accounts.connect_with_fields({
      service: ORCHARD,
      account_id: null,
      mcp_address: ADDRESS,
      auth_type: 'api_key',
      fields: { apiKey: 'invented-key' },
    });
  const clock = new TestClock(new Date(now * 1000).toISOString());
  return {
    database,
    agents,
    rows,
    alerts,
    /** The others who wait for the same sign-in, as each card of Review names them. */
    names: () =>
      database.read((sql) =>
        read_review_queue(sql).entries.flatMap(({ cards }) =>
          cards.flatMap((card) => (card.kind === 'ask' ? [card.also_waiting] : [])),
        ),
      ),
    asks: () =>
      database.read((sql) =>
        read_review_queue(sql).entries.flatMap(({ ask }) => (ask ? [ask] : [])),
      ),
    /** What a screen gets for this conversation. */
    conversation_view: (n: number): Record<string, any> =>
      database.read((sql) => {
        const key = ['conversation', chat(n)] as const;
        const value = record(sql, key);
        return project({ kind: key[0], id: key[1], value } as NavigationRecord).value;
      }),
    /** It grows for each Ticket's conversation that is published again. */
    revisions: () =>
      database.read((sql) =>
        sql.all(
          'SELECT conversation_id,revision FROM signal_publication_values WHERE conversation_id!=? ORDER BY conversation_id',
          [chat(chats + managers)],
        ),
      ),
    restart: () => {
      navigation!.close();
      start();
    },
    /** What `staff ticket list` and the lists of the apps say that each Ticket needs. */
    needs: async () => {
      const tickets = agents
        .filter(({ kind }) => kind === 'ticket')
        .map(({ id }): Record<string, unknown> => ({ id }));
      await add_work_attention(database, tickets);
      return tickets.map(({ needs }) => needs);
    },
    /** The distinct lists of rows that somebody could see during this work. */
    seen_during: async (work: () => Promise<unknown>) => {
      history = [];
      watching = true;
      await work();
      watching = false;
      return [...new Set(history.map((shown) => shown.join()))];
    },
    sign_in: async (
      n: number,
      service = ORCHARD,
      account_id: string | null = null,
      seconds = 10,
    ) => {
      time += seconds;
      const asked = await accounts.request_sign_in(ctx(n), service, 'Push the work', account_id);
      if (asked.state !== 'waiting') throw new Error('no sign-in is missing');
      return asked.card_id;
    },
    connect,
    disconnect: (account_id: string) => accounts.disconnect(account_id),
    decline: (card_id: string) => operations.permissions.answer(card_id, 'decline'),
    /** The save of the next change in this chat fails. */
    fail_save: (n: number) => {
      const save = core.record_events_transaction.bind(core);
      const failing = vi.spyOn(core, 'record_events_transaction');
      failing.mockImplementation(async (id, work) => {
        if (id !== chat(n)) return await save(id, work);
        failing.mockRestore();
        throw new Error('invented save failure');
      });
    },
    before_next_save: (work: () => Promise<unknown>) => {
      const save = core.record_events_transaction.bind(core);
      const next = vi.spyOn(core, 'record_events_transaction');
      next.mockImplementationOnce(async (id, change) => {
        next.mockRestore();
        await work();
        return (await save(id, change)) as never;
      });
    },
    /** The server stops after the cards are closed and before the first message. */
    connect_and_stop: async () => {
      const stopped = vi.spyOn(cards, 'dispatch').mockRejectedValue(new Error('invented stop'));
      await connect();
      stopped.mockRestore();
    },
    /** The server stops after the first card is closed, and before the first message. */
    connect_and_stop_at_the_cards: async () => {
      const save = core.record_events_transaction.bind(core);
      const saves = vi.spyOn(core, 'record_events_transaction');
      saves.mockImplementation(async () => Promise.reject(new Error('invented stop')));
      saves.mockImplementationOnce(save as typeof core.record_events_transaction);
      const dispatch = vi.spyOn(cards, 'dispatch').mockRejectedValue(new Error('invented stop'));
      await expect(connect()).rejects.toThrow('invented stop');
      saves.mockRestore();
      dispatch.mockRestore();
    },
    ask_for_key: (n: number) => {
      time += 10;
      const request = {
        ...{ request_id: randomUUID(), name: `Key ${n}`, provider: 'Meadow', use: 'Read' },
        ...{ auth_kind: 'bearer', header_name: null, help: null, help_url: null },
        replacement: null,
      };
      // Only a key with this name would open the vault.
      const vault = {} as Vault;
      return core.record_events_transaction(chat(n), (tx) =>
        create_key_request(tx, request, { ctx: ctx(n), now: time, vault }),
      );
    },
    /** A pause for an update refuses each message, and then it ends. */
    connect_in_a_pause: async () => {
      sent.mockRejectedValue(core.write_admission.refusal());
      await connect();
      sent.mockReset().mockResolvedValue(new PromptDeliveryStarted());
      core.write_admission.close('update', 'writes_closed');
      core.write_admission.reopen('update');
      await vi.waitFor(() => expect(sent).toHaveBeenCalled());
      await cards.settled();
    },
    /** The chat saved this message before the stop, so its own recovery has it. */
    chat_has_message: (n: number) =>
      database.write((tx) =>
        tx.run(
          `INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,target,payload,state,attempt_id)
          SELECT a.sender_message_id,c.conversation_id,'ticket',?,'{}','{}','sending','try'
          FROM connection_card_delivery_attempts a JOIN connection_cards c USING(card_id)
          WHERE c.conversation_id=?`,
          [agents[n - 1]!.id, chat(n)],
        ),
      ),
    /** The next start of the server, as `areas.ts` and the start of the services do it. */
    next_start: async (restored = false) => {
      if (restored) await mark_restored(directory);
      database.write((tx) =>
        connection_cards.reconcile_deliveries(tx, unsettled_restore_of_home(config.db_path)),
      );
      operations.start_checks();
      await cards.settled();
      restore_is_settled(directory);
    },
    deliveries: () =>
      database.read((sql) =>
        sql
          .all<{ status: string }>(
            'SELECT status FROM connection_card_delivery_attempts a JOIN connection_cards c USING(card_id) ORDER BY c.rowid',
          )
          .map(({ status }) => status),
      ),
    /** Each chat that heard something, with the words. */
    heard: () => sent.mock.calls.map(([id, content]) => [id, JSON.stringify(content)] as const),
    states: () =>
      database.read((sql) =>
        sql
          .all<{ state: string }>(
            "SELECT json_extract(body,'$.state') state FROM connection_cards ORDER BY created_at,rowid",
          )
          .map(({ state }) => state),
      ),
    settle: (n: number, settled: boolean) =>
      database.write((tx) =>
        set_manager_settled(tx, agents[n - 1]!.id, { settled, principal: OWNER, clock }),
      ),
    script: (n: number, type: 'script' | 'cloud_setup' = 'script') => {
      time += 10;
      return cards.record(chat(n), (tx) =>
        cards.create(
          tx,
          {
            ctx: ctx(n),
            conversation: chat(n),
            account_id: 'other',
            card: {
              type,
              service: 'meadow',
              service_name: 'Meadow',
              account_id: 'other',
              account_name: null,
              // Review must still show the request if it cannot fit in the navigation record.
              script_id: 'work/'.repeat(900) + 'report.sh',
              script_name: 'report.sh',
              script_sha256: 'a',
            } as unknown as ConnectionCard,
          },
          'pending',
        ),
      );
    },
    /** The running turn asks for a permission, or its question ends. */
    turn_question: (n: number, asks = true) => {
      time += 10;
      const id = chat(n);
      const runtime = (turns[id] ??= { turn: null });
      const turn: PendingTurn | null = asks
        ? {
            pending_permission_ask_ids: new Set(['ask']),
            pending_user_input_questions: new Map(),
            answering_request_ids: new Set(),
          }
        : null;
      const [kind, payload] = asks
        ? ['permission_asked', { ask_id: 'ask', title: 'Run', detail: 'ls', options: [] }]
        : ['turn_ended', { ending: 'completed' }];
      producer!.save_attempt(
        id,
        () =>
          database.write((tx) => {
            const { next } = tx.get<{ next: number }>(
              'SELECT latest_sequence+1 AS next FROM conversations WHERE conversation_id=?',
              [id],
            )!;
            tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
              id,
              next,
              kind,
              JSON.stringify(payload),
              time,
            ]);
            tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
              next,
              id,
            ]);
          }),
        [field_mutation(runtime, 'turn', turn)],
      );
    },
  };
}

/** Many chats that need one sign-in are one row, one alert and a count of one. */
async function one_row_and_one_alert(): Promise<void> {
  const h = await home(30);
  const alerts: number[] = [];
  for (let n = 1; n <= 30; n++) {
    // All in the same second, and the home can send an alert after each one.
    await h.sign_in(n, ORCHARD, null, 0);
    alerts.push(...h.alerts());
  }
  expect({ rows: h.rows(), alerts }).toEqual({ rows: [[1, 'sign_in']], alerts: [1] });
  // Without this, the User and the Managers see 29 idle Workers and no reason.
  expect(await h.needs()).toEqual(Array(30).fill('owner_answer'));
}

/** A later question of each chat shows at once, with its alert. */
async function later_questions_show(): Promise<void> {
  for (const [ask, shown] of [
    ['script', 'script'],
    ['turn_question', 'permission'],
  ] as const) {
    const h = await home(3);
    for (const n of [1, 2, 3]) await h.sign_in(n);
    h.alerts();
    await h[ask](1);
    // The sign-in stays on the page of the chat that asked first, above the question.
    const first = [
      [1, 'sign_in'],
      [1, shown],
    ];
    expect([h.rows(), h.alerts()]).toEqual([first, [1]]);
    await h[ask](3);
    expect([h.rows(), h.alerts()]).toEqual([[...first, [3, shown]], [3]]);
  }
  // One chat alone shows the sign-in again after its question, and the next question alerts too.
  const h = await home(1);
  await h.sign_in(1);
  h.alerts();
  h.turn_question(1);
  const both = [
    [1, 'sign_in'],
    [1, 'permission'],
  ];
  expect([h.rows(), h.alerts()]).toEqual([both, [1]]);
  h.turn_question(1, false);
  expect([h.rows(), h.alerts()]).toEqual([[[1, 'sign_in']], []]);
  h.turn_question(1);
  expect([h.rows(), h.alerts()]).toEqual([both, [1]]);
  // The sign-in comes after the question of the first chat, which is a Ticket or a Manager. It
  // alerts one time, and the others who wait stand on its card.
  for (const first of [1, 3]) {
    const later = await home(2, 1);
    later.turn_question(first);
    expect(later.alerts()).toEqual([first]);
    await later.sign_in(first);
    expect(later.alerts()).toEqual([first]);
    await later.sign_in(2);
    later.restart();
    later.turn_question(first, false);
    expect([later.rows(), later.alerts()]).toEqual([[[first, 'sign_in']], []]);
  }
}

/** The one sign-in wakes each chat that waits, one time. */
async function each_chat_hears_the_sign_in(): Promise<void> {
  const h = await home(4);
  for (const n of [1, 2, 3]) await h.sign_in(n);
  h.alerts();
  expect(await h.seen_during(() => h.connect())).toEqual(['chat-1', '']);
  expect([h.rows(), h.alerts()]).toEqual([[], []]);
  expect(h.states()).toEqual(['connected', 'connected', 'connected']);
  expect(
    h
      .heard()
      .map(([id]) => id)
      .sort(),
  ).toEqual(['chat-1', 'chat-2', 'chat-3']);
  expect(h.heard().every(([, words]) => words.includes('is connected'))).toBe(true);
}

/** Each agent hears the end one time, also after a failed save, a pause or a stop. */
async function no_agent_stays_idle(): Promise<void> {
  const waiting = async () => {
    const h = await home(3);
    for (const n of [1, 2, 3]) await h.sign_in(n);
    h.alerts();
    const heard = () =>
      h
        .heard()
        .map(([id]) => id)
        .sort();
    return { ...h, told: heard };
  };
  const all = ['chat-1', 'chat-2', 'chat-3'];

  const failed = await waiting();
  // Chat 1 has the row, so its card is the last.
  failed.fail_save(1);
  await expect(failed.connect()).rejects.toThrow('invented save failure');
  expect(failed.told()).toEqual(['chat-2', 'chat-3']);
  expect(failed.states()).toEqual(['pending', 'connected', 'connected']);
  await failed.connect();
  expect(failed.told()).toEqual(all);

  const paused = await waiting();
  await paused.next_start();
  await paused.connect_in_a_pause();
  expect(paused.told()).toEqual(all);

  const stopped = await waiting();
  await stopped.connect_and_stop();
  stopped.chat_has_message(3);
  expect(stopped.told()).toEqual([]);
  await stopped.next_start();
  await stopped.next_start();
  expect(stopped.told()).toEqual(['chat-1', 'chat-2']);
  expect(stopped.deliveries()).toEqual(['started', 'started', 'queued']);

  const restored = await waiting();
  await restored.connect_and_stop();
  await restored.next_start(true);
  await restored.next_start();
  expect(restored.told()).toEqual([]);
  expect(restored.deliveries()).toEqual(['uncertain', 'uncertain', 'uncertain']);
}

/** A stop between two cards leaves some open, and the next start ends them. */
async function a_start_ends_the_other_cards(): Promise<void> {
  for (const restored of [false, true]) {
    const h = await home(5);
    const signed_out = (id: string, service: string) =>
      h.database.write((tx) =>
        tx.run(
          `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at)
          VALUES(?,?,'Meadow','meadow','api_key','none','signed_out',0,0)`,
          [id, service],
        ),
      );
    signed_out('ada', MEADOW);
    await h.sign_in(4, MEADOW, 'ada');
    for (const n of [1, 2, 3]) await h.sign_in(n);
    await h.connect_and_stop_at_the_cards();
    const left_open = ['pending', 'pending', 'connected', 'pending'];
    expect([h.states(), h.heard()]).toEqual([left_open, []]);
    await h.next_start(restored);
    if (restored) {
      expect(h.states()).toEqual(left_open);
      continue;
    }
    // The other account of the service was there before, so it is no answer to this card.
    signed_out('gone', ORCHARD);
    await h.sign_in(5, ORCHARD, 'gone');
    h.database.write((tx) => tx.run("DELETE FROM connection_accounts WHERE account_id='gone'"));
    await h.next_start();
    expect(h.states()).toEqual(['pending', 'connected', 'connected', 'connected', 'pending']);
    expect(
      h
        .heard()
        .map(([id]) => id)
        .sort(),
    ).toEqual(['chat-1', 'chat-2', 'chat-3']);
  }
}

/** A key request of a Manager makes one alert, and none beside another question. */
async function a_key_request_alerts(): Promise<void> {
  // Chat 1 is a Ticket, and the others are Managers.
  const h = await home(1, 3);
  for (const n of [1, 2]) {
    await h.ask_for_key(n);
    expect(h.alerts()).toEqual([n]);
    await h.ask_for_key(n);
    h.restart();
    expect(h.alerts()).toEqual([]);
  }
  await h.script(4, 'cloud_setup');
  expect(h.alerts()).toEqual([]);
  await h.script(3);
  expect(h.alerts()).toEqual([3]);
  await h.ask_for_key(3);
  expect(h.alerts()).toEqual([]);
}

/** The row goes to another chat when its own chat cannot show it. */
async function the_row_is_not_lost(): Promise<void> {
  const h = await home(5, 1);
  // The Manager is the first that asks, so it has the row and the alert.
  for (const n of [6, 1, 2, 3, 4, 5]) await h.sign_in(n);
  expect([h.rows(), h.alerts()]).toEqual([[[6, 'sign_in']], [6]]);
  const ticket = (n: number) => read(h.database, h.agents[n - 1]!.id);
  const settled = manager(h.database, 'Settled');
  edit(h.database, ticket(2), { manager_id: settled });
  const settle = (value: boolean) =>
    h.database.write((tx) =>
      set_manager_settled(tx, settled, {
        settled: value,
        principal: OWNER,
        clock: new TestClock(new Date(now * 1000).toISOString()),
      }),
    );
  for (const [leave, next] of [
    [() => h.settle(6, true), 1],
    [
      () =>
        h.database.write((tx) =>
          apply(tx, 'backlog', ticket(1).id, { principal: OWNER, now, is_backlogged: true }),
        ),
      2,
    ],
    [() => settle(true), 3],
    [() => advance(h.database, ticket(3)), 4],
    [
      () => h.database.write((tx) => apply(tx, 'delete', ticket(4).id, { principal: OWNER, now })),
      5,
    ],
  ] as const) {
    leave();
    expect([h.rows(), h.alerts()]).toEqual([[[next, 'sign_in']], []]);
  }
  // Only the chat with the row is published again, because its card names the others who wait.
  h.settle(6, false);
  const published = h.revisions();
  expect(h.names()).toEqual([['Ticket 5']]);
  settle(false);
  expect(h.names()).toEqual([['Ticket 2', 'Ticket 5']]);
  settle(true);
  expect(h.names()).toEqual([['Ticket 5']]);
  expect(h.revisions()).toEqual(published);
  h.settle(6, true);
  expect([h.rows(), h.alerts()]).toEqual([[[5, 'sign_in']], []]);
  // It comes back with its Manager, and still makes no second alert.
  settle(false);
  expect([h.rows(), h.alerts()]).toEqual([[[2, 'sign_in']], []]);
  h.settle(6, false);
  expect([h.rows(), h.alerts()]).toEqual([[[6, 'sign_in']], []]);
  // A question that comes back with its Manager makes no second alert either.
  h.turn_question(2);
  expect(h.alerts()).toEqual([2]);
  settle(true);
  expect([h.rows(), h.alerts()]).toEqual([[[6, 'sign_in']], []]);
  settle(false);
  expect(h.rows()).toEqual(expect.arrayContaining([[2, 'permission']]));
  expect(h.alerts()).toEqual([]);
}

/** Decline counts for every chat that waits, and no other chat shows the row. */
async function decline_counts_for_all(): Promise<void> {
  // The chat that declines can be one without the row.
  for (const pressed of [0, 2]) {
    const h = await home(3);
    const cards: string[] = [];
    for (const n of [1, 2, 3]) cards.push(await h.sign_in(n));
    h.alerts();
    expect(await h.seen_during(() => h.decline(cards[pressed]!))).toEqual(['chat-1', '']);
    expect([h.rows(), h.alerts()]).toEqual([[], []]);
    expect(h.states()).toEqual(['declined', 'declined', 'declined']);
    expect(h.heard()).toHaveLength(3);
    expect(h.heard().every(([, words]) => words.includes('declined this'))).toBe(true);
  }
  // A chat that asks while the answer goes out keeps its own request.
  const h = await home(3);
  const card = await h.sign_in(1);
  await h.sign_in(2);
  h.before_next_save(() => h.sign_in(3));
  await h.decline(card);
  expect(h.states().sort()).toEqual(['declined', 'declined', 'pending']);
  expect(h.rows()).toEqual([[3, 'sign_in']]);
}

/** Two services and two accounts are two rows, also in one chat of a shared sign-in. */
async function two_sign_ins_are_two_rows(): Promise<void> {
  const h = await home(4);
  h.database.write((tx) => {
    for (const id of ['ada', 'ben'])
      tx.run(
        `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at)
        VALUES(?,?,'Meadow','meadow','api_key','none','signed_out',0,0)`,
        [id, MEADOW],
      );
  });
  await h.sign_in(1);
  await h.sign_in(2);
  await h.sign_in(3, MEADOW, 'ada');
  await h.sign_in(4, MEADOW, 'ben');
  const three = [1, 3, 4].map((n) => [n, 'sign_in']);
  expect([h.rows(), h.alerts()]).toEqual([three, [1, 3, 4]]);
  const gmail = await h.sign_in(1, 'gmail');
  // Chat 1 asked first for both of its sign-ins.
  expect(h.rows().map(([n]) => n)).toEqual([1, 1, 3, 4]);
  expect(h.names()).toEqual([['Ticket 2'], [], [], []]);
  expect(h.alerts()).toEqual([1]);
  await h.decline(gmail);
  expect(h.states().filter((state) => state === 'declined')).toHaveLength(1);
  expect(h.rows()).toHaveLength(3);
}

/** A restart of the home keeps the one row and makes no alert. */
async function a_restart_keeps_the_row(): Promise<void> {
  const h = await home(3);
  for (const n of [1, 2, 3]) await h.sign_in(n);
  h.alerts();
  h.turn_question(1);
  h.alerts();
  h.restart();
  const both = [
    [1, 'sign_in'],
    [1, 'permission'],
  ];
  expect([h.rows(), h.alerts()]).toEqual([both, []]);
  h.turn_question(1, false);
  h.restart();
  expect([h.rows(), h.alerts()]).toEqual([[[1, 'sign_in']], []]);
  await h.script(1);
  expect(h.alerts()).toEqual([1]);
}

/** The apps get the same fields as before. */
async function the_apps_read_the_same_fields(): Promise<void> {
  const h = await home(2);
  for (const n of [1, 2]) await h.sign_in(n);
  for (const n of [1, 2]) {
    const view = h.conversation_view(n);
    expect(Object.keys(view).sort()).toEqual([
      'attention',
      'first_unread_owner_message_at',
      'latest_ask_at',
      'latest_owner_message_sequence',
      'owner_read_through_sequence',
    ]);
    expect(view.attention.current).toEqual({
      activity: 'idle',
      signal: { working: false, message_for_owner: false },
      awaiting_answer: true,
      last_turn_failed: false,
    });
  }
  const [ask] = h.asks();
  expect(Object.keys(ask!).sort()).toEqual([
    'address_id',
    'conversation_id',
    'owner_id',
    'owner_kind',
    'pending_ask',
    'recap',
    'skip_mark',
    'skipped',
    'title',
    'waiting_since',
  ]);
}

/** An older home with a row for each chat goes to one row without an alert. */
async function an_update_leaves_one_row(): Promise<void> {
  const h = await home(3);
  for (const n of [1, 2, 3]) await h.sign_in(n);
  h.alerts();
  h.database.write((tx) => {
    tx.run('UPDATE notification_attention_edges SET context_json=NULL');
    for (const { id } of h.agents.slice(1))
      tx.run(
        "UPDATE notification_attention_state SET active=1 WHERE subject_id=? AND notification_type='awaiting_answer'",
        [id],
      );
  });
  h.restart();
  expect([h.rows(), h.alerts()]).toEqual([[[1, 'sign_in']], []]);
  h.turn_question(1);
  expect(h.alerts()).toEqual([1]);
}

/** A new connection answers the cards of a disconnected account too. */
async function a_disconnected_account_leaves_no_row(): Promise<void> {
  const h = await home(2);
  const { account_id } = await h.connect();
  h.database.write((tx) => tx.run("UPDATE connection_accounts SET state='signed_out'"));
  await h.sign_in(1);
  await h.disconnect(account_id);
  await h.sign_in(2);
  expect(h.rows()).toEqual([[1, 'sign_in']]);
  await h.connect();
  expect(h.states()).toEqual(['connected', 'connected']);
  expect(h.rows()).toEqual([]);
}

export async function check_shared_sign_in(): Promise<void> {
  try {
    await one_row_and_one_alert();
    await later_questions_show();
    await each_chat_hears_the_sign_in();
    await no_agent_stays_idle();
    await a_start_ends_the_other_cards();
    await a_key_request_alerts();
    await the_row_is_not_lost();
    await decline_counts_for_all();
    await two_sign_ins_are_two_rows();
    await a_restart_keeps_the_row();
    await the_apps_read_the_same_fields();
    await an_update_leaves_one_row();
    await a_disconnected_account_leaves_no_row();
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }
}
