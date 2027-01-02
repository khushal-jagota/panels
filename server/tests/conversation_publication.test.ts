import { expect, test } from 'vitest';
import { fixture } from './ticket_fixture.ts';
import { capture_conversation_attention } from '../notifications/attention.ts';
import {
  delivery_is_current,
  queue_deliveries,
  reconcile_attention,
  set_preference,
} from '../notifications/data.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import * as persistence from '../conversation/publication/persistence.ts';
import { field_mutation } from '../conversation/runtime/save_attempt.ts';
import { SignalBatch, SignalSnapshot } from '../conversation/contracts.ts';
import type { SignalAttachment } from '../conversation/contracts.ts';
import { installSignal, participateSignal } from '../navigation/publication.ts';
import { end_wait, start_wait } from '../github/check_waits/data.ts';

function setup() {
  let producer: SignalPublicationCoordinator | undefined;
  let fail = false;
  let owned = true;
  let changes = 0;
  const statements = new Set<string>();
  /** The same transaction, with each statement noted. */
  const noted = (tx: TransactionSql): TransactionSql => ({
    ...tx,
    get: (statement, parameters) => (statements.add(statement), tx.get(statement, parameters)),
    all: (statement, parameters) => (statements.add(statement), tx.all(statement, parameters)),
  });
  const database = fixture({
    onChange: () => {
      changes += 1;
    },
    commitSteps: [
      (tx) => producer?.finalize_signal(noted(tx)),
      () => {
        if (fail) throw new Error('after publication');
      },
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'navigation',7,'view-epoch',0)");
    tx.run(`INSERT INTO conversations
      (conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('c','codex','model','/synthetic','full',0)`);
  });
  const create_producer = () =>
    new SignalPublicationCoordinator({
      database: {
        ...database,
        read: database.read,
        write: (work, options) => database.write((tx) => work(noted(tx)), options),
      } as Database,
      require_runtime_ownership: () => {
        if (!owned) throw new Error('lease closed');
      },
      published: (tx, id, attention) => capture_conversation_attention(tx, id, 0, attention),
    });
  const runtime: {
    turn: {
      pending_permission_ask_ids: Set<string>;
      pending_user_input_questions: Map<string, unknown>;
      answering_request_ids: Set<string>;
    } | null;
  } = { turn: null };
  const start = () => {
    producer = create_producer();
    producer.bind_runtime(() => runtime.turn);
    producer.initialize();
  };
  start();
  let attachment: SignalAttachment;
  const batches: SignalBatch[] = [];
  const attach = () => {
    attachment = producer!.attach_signal_publication({
      install: (tx, snapshot) =>
        installSignal(tx, snapshot, { rebuild: () => {}, finalize: () => {} }),
      participate: (tx, batch) => {
        participateSignal(tx, batch);
        batches.push(batch);
      },
      unavailable: () => {},
    });
    return attachment;
  };
  attach();
  const attention = () => database.read((sql) => persistence.values(sql)[0].attention);
  const cursor = () => database.read(persistence.cursor);
  const accepted = () =>
    database.read((sql) =>
      sql.get<{ sequence: string; last_batch: string }>(
        'SELECT sequence,last_batch FROM navigation_signal_installation',
      ),
    )!;
  const saved = (work: (tx: TransactionSql) => void) => database.write(work);
  return {
    get producer() {
      return producer!;
    },
    /** The next server over the same record and a turn that its machine kept. */
    restart: () => {
      producer!.invalidate('shutdown');
      start();
      attach();
    },
    database,
    statements,
    noted,
    runtime,
    batches,
    attach,
    attention,
    cursor,
    accepted,
    saved,
    fail: (value: boolean) => {
      fail = value;
    },
    revoke: () => {
      owned = false;
    },
    changes: () => changes,
  };
}

test('runtime, asks, background work, unread, and a failure share committed facts', () => {
  const f = setup();
  f.saved((tx) => {
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','c')");
    set_preference(tx, 'chief', 'awaiting_answer', true, 0);
    tx.run(
      `INSERT INTO conversation_events VALUES('c',1,'permission_asked','{"ask_id":"ask","title":"Run a command","detail":"ls","options":[]}',5)`,
    );
    tx.run(
      `INSERT INTO conversation_events VALUES('c',2,'user_input_requested','{"request_id":"question"}',6)`,
    );
  });
  const turn = {
    pending_permission_ask_ids: new Set<string>(['ask']),
    pending_user_input_questions: new Map<string, unknown>(),
    answering_request_ids: new Set<string>(),
  };
  f.producer.save_attempt('c', () => f.saved(() => {}), [field_mutation(f.runtime, 'turn', turn)]);
  expect(f.attention()).toEqual({
    activity: 'waiting_for_you',
    signal: { working: true, message_for_owner: false },
    awaiting_answer: true,
    open_questions: [{ kind: 'permission', request_id: 'ask', sequence: 1, asked_at: 5 }],
    last_turn_failed: false,
    review_ask: { kind: 'question' },
    review_sign_ins: [],
    waiting_sign_ins: [],
    unread_urgent_message: null,
  });
  const question = {
    ...turn,
    pending_permission_ask_ids: new Set<string>(),
    pending_user_input_questions: new Map([['question', {}]]),
    answering_request_ids: new Set<string>(),
  };
  f.producer.save_attempt('c', () => f.saved(() => {}), [
    field_mutation(f.runtime, 'turn', question),
  ]);
  expect(f.attention().awaiting_answer).toBe(true);
  // A later question must not rename an alert already raised for a permission.
  const alerts: Parameters<typeof queue_deliveries>[2] = [];
  f.saved((tx) => queue_deliveries(tx, 0, alerts));
  expect(alerts.map(({ intent }) => intent)).toMatchObject([
    { title: 'Run a command', body: 'The Boss needs your permission.' },
  ]);
  f.producer.save_attempt(
    'c',
    () =>
      f.saved((tx) => {
        tx.run("INSERT INTO conversation_background_tasks VALUES('c','task','Task')");
        tx.run(`INSERT INTO conversation_events VALUES('c',3,'message_to_owner','{}',0)`);
        tx.run(
          `INSERT INTO conversation_events VALUES('c',4,'turn_ended','{"ending":"failed"}',0)`,
        );
      }),
    [field_mutation(f.runtime, 'turn', null)],
  );
  expect(f.attention()).toEqual({
    activity: 'background',
    signal: { working: true, message_for_owner: true },
    awaiting_answer: false,
    open_questions: [],
    last_turn_failed: true,
    review_ask: null,
    review_sign_ins: [],
    waiting_sign_ins: [],
    unread_urgent_message: null,
  });
  f.saved((tx) => {
    tx.run("INSERT INTO conversation_events VALUES('c',5,'agent_turn_started','{}',0)");
    tx.run("UPDATE conversations SET owner_read_through_sequence=5 WHERE conversation_id='c'");
    tx.run("DELETE FROM conversation_background_tasks WHERE conversation_id='c'");
  });
  expect(f.attention()).toEqual({
    activity: 'idle',
    signal: { working: false, message_for_owner: false },
    awaiting_answer: false,
    open_questions: [],
    last_turn_failed: false,
    review_ask: null,
    review_sign_ins: [],
    waiting_sign_ins: [],
    unread_urgent_message: null,
  });
  const pull = { repository: 'acorn-books/shop', number: 7 };
  const agent = { kind: 'chief', id: 'chief' } as const;
  f.saved((tx) =>
    start_wait(tx, { ...pull, agent, account_id: 'one', rules: null, seen: null, started_at: 1 }),
  );
  // The home waits for GitHub. No turn runs, and the agent still works.
  expect(f.attention()).toMatchObject({ activity: 'background', signal: { working: true } });
  f.restart();
  expect(f.attention().activity).toBe('background');
  f.saved((tx) => end_wait(tx, agent, pull));
  expect(f.attention()).toMatchObject({ activity: 'idle', signal: { working: false } });
  const accepted = f.database.read((sql) =>
    sql.get<{ attention: string }>(
      "SELECT attention FROM navigation_signal_publications WHERE conversation_id='c'",
    ),
  )!;
  expect(JSON.parse(accepted.attention)).toEqual(f.attention());
});

test('a Chief key request keeps attention and one alert active until it is settled', () => {
  const f = setup();
  const card = (state: string) =>
    JSON.stringify({
      kind: 'credential_request',
      request_id: 'r-1',
      state,
      name: 'SAMPLE',
      provider: 'Sample',
      use: 'Read the sample data.',
      auth_kind: 'bearer',
      header_name: null,
      help: null,
      help_url: null,
      replacement: null,
      credential: null,
      delivery: null,
    });
  f.saved((tx) => {
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','c')");
    tx.run("INSERT INTO connection_key_requests VALUES('r-1','c','chief','chief','{}',?,0,0)", [
      card('pending'),
    ]);
    tx.run("INSERT INTO conversation_events VALUES('c',1,'credential_request',?,0)", [
      JSON.stringify({ request: JSON.parse(card('pending')) }),
    ]);
    tx.run("UPDATE conversations SET latest_sequence=1 WHERE conversation_id='c'");
    set_preference(tx, 'chief', 'awaiting_answer', true, 0);
  });
  expect(f.attention()).toEqual({
    activity: 'idle',
    signal: { working: false, message_for_owner: false },
    awaiting_answer: true,
    open_questions: [],
    last_turn_failed: false,
    review_ask: { kind: 'question' },
    review_sign_ins: [],
    waiting_sign_ins: [],
    unread_urgent_message: null,
  });
  const turn = {
    pending_permission_ask_ids: new Set<string>(),
    pending_user_input_questions: new Map<string, unknown>(),
    answering_request_ids: new Set<string>(),
  };
  f.producer.save_attempt('c', () => f.saved(() => {}), [field_mutation(f.runtime, 'turn', turn)]);
  expect(f.attention()).toMatchObject({ signal: { working: true }, awaiting_answer: true });
  // A start reads every conversation at once. It must reach the same status as the live read.
  const live = f.attention();
  f.restart();
  expect(f.attention()).toEqual(live);
  f.producer.save_attempt('c', () => f.saved(() => {}), [field_mutation(f.runtime, 'turn', null)]);
  expect(f.attention().awaiting_answer).toBe(true);
  // A turn-only alert check can miss the key on write or clear it at startup.
  const allowed: Parameters<typeof queue_deliveries>[2] = [];
  f.saved((tx) => queue_deliveries(tx, 0, allowed));
  expect(allowed.map(({ edge }) => edge.notification_type)).toEqual(['awaiting_answer']);
  expect(allowed[0]!.intent.title).toBe('Add a key from Sample');
  expect(allowed[0]!.intent.body).toBe('The Boss needs your answer.');
  const current = () => f.database.read((sql) => delivery_is_current(sql, allowed[0]!.edge, 1));
  f.saved((tx) => {
    reconcile_attention(tx);
    expect(queue_deliveries(tx, 0)).toBe(0);
  });
  expect(current()).toBe(true);
  f.saved((tx) => {
    tx.run("UPDATE connection_key_requests SET body=? WHERE request_id='r-1'", [card('saved')]);
    tx.run("INSERT INTO conversation_events VALUES('c',2,'credential_request',?,0)", [
      JSON.stringify({ request: JSON.parse(card('saved')) }),
    ]);
    tx.run("UPDATE conversations SET latest_sequence=2 WHERE conversation_id='c'");
  });
  expect(f.attention().awaiting_answer).toBe(false);
  expect(current()).toBe(false);
  // Server start works out every status in one batch. A waiting key must count there too.
  f.saved((tx) =>
    tx.run("UPDATE connection_key_requests SET body=? WHERE request_id='r-1'", [card('pending')]),
  );
  const restarted = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
  });
  restarted.bind_runtime(() => null);
  restarted.initialize();
  expect(f.attention().awaiting_answer).toBe(true);
});

// Risk: a write or a start reads the whole history of a conversation again. That made each write to
// a long conversation take 100 ms, and each start take over a minute. Row counts cannot show it,
// because one aggregate row can hide a full walk, so this reads the plan of every statement used.
test('neither a write with an open question nor a start walks the history of a conversation', () => {
  const f = setup();
  const turn = {
    pending_permission_ask_ids: new Set(['ask']),
    pending_user_input_questions: new Map<string, unknown>(),
    answering_request_ids: new Set<string>(),
  };
  f.saved((tx) =>
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','c')"),
  );
  f.producer.save_attempt(
    'c',
    () =>
      f.saved((tx) =>
        tx.run(
          `INSERT INTO conversation_events VALUES('c',1,'permission_asked','{"ask_id":"ask","title":"Run a command","detail":"ls","options":[]}',5)`,
        ),
      ),
    [field_mutation(f.runtime, 'turn', turn)],
  );
  expect(f.attention().open_questions).toHaveLength(1);
  const live = f.attention();
  f.restart();
  expect(f.attention()).toEqual(live);
  f.saved((tx) => reconcile_attention(f.noted(tx)));
  const reads = [...f.statements].filter((statement) => statement.includes('conversation_events'));
  // The status, the open questions and the start reconciliation each read the events.
  expect(reads.length).toBeGreaterThanOrEqual(3);
  const walks = f.database.read((sql) =>
    reads.flatMap((statement) =>
      sql
        .all<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${statement}`,
          statement
            .split('?')
            .slice(1)
            .map(() => '[]'),
        )
        .map(({ detail }) => detail)
        .filter(
          (detail) =>
            /^(SCAN|SEARCH) (a|e|r|s|conversation_events)\b/.test(detail) &&
            !/\(conversation_id=\? AND (kind|sequence)=\?/.test(detail) &&
            // This index holds only questions. On any other, a range of sequences is a walk.
            !/ INDEX conversation_ask_latest \(/.test(detail),
        ),
    ),
  );
  expect(walks).toEqual([]);
});

// Risk: after the upgrade dropped the mark for a failure that the User saw, the first start can
// raise that old failure as a new alert.
test('an old failure shows as failed at the next start and alerts nobody', () => {
  const f = setup();
  const now = 10_000;
  f.saved((tx) => {
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','c')");
    set_preference(tx, 'chief', 'errored', true, 0);
    tx.run(`INSERT INTO conversation_events VALUES('c',1,'turn_ended','{"ending":"failed"}',100)`);
    tx.run("UPDATE conversations SET latest_sequence=1 WHERE conversation_id='c'");
  });
  f.saved((tx) => {
    tx.run('DELETE FROM notification_attention_edges');
    tx.run('DELETE FROM notification_attention_state');
    reconcile_attention(tx);
  });
  expect(f.attention().last_turn_failed).toBe(true);
  const allowed: Parameters<typeof queue_deliveries>[2] = [];
  f.saved((tx) => queue_deliveries(tx, now, allowed));
  const edge = {
    subject_kind: 'manager',
    subject_id: 'chief',
    notification_type: 'errored',
    generation: 1,
  };
  expect(f.database.read((sql) => delivery_is_current(sql, edge, 101))).toBe(true);
  expect(
    allowed.filter(({ edge }) => f.database.read((sql) => delivery_is_current(sql, edge, now))),
  ).toEqual([]);
});

test('unchanged attention and ordered association-only input advance accepted producer cursors', () => {
  const f = setup();
  const before = f.cursor();
  f.saved((tx) => tx.run("UPDATE conversations SET model='other' WHERE conversation_id='c'"));
  expect(f.cursor().sequence).toBe(before.sequence + 1);
  expect(f.batches.at(-1)?.replacements).toEqual([]);
  expect(f.accepted().sequence).toBe(String(f.cursor().sequence));
  f.saved((tx) => {
    for (const owner_id of ['first', 'second'])
      tx.run('INSERT INTO signal_publication_associations(value) VALUES(?)', [
        persistence.encode({
          owner_kind: 'ticket',
          owner_id,
          relation: 'current',
          before_conversation_id: null,
          after_conversation_id: 'c',
        }),
      ]);
  });
  expect(f.cursor().sequence).toBe(before.sequence + 2);
  expect(f.batches.at(-1)?.associations.map((item) => item.owner_id)).toEqual(['first', 'second']);
  expect(f.database.read((sql) => sql.all('SELECT * FROM signal_publication_dirty'))).toEqual([]);
  expect(
    f.database.read((sql) => sql.all('SELECT * FROM signal_publication_associations')),
  ).toEqual([]);
  expect(
    f.database.read((sql) =>
      sql.get<{ revision: number }>(
        "SELECT revision FROM signal_publication_values WHERE conversation_id='c'",
      ),
    )?.revision,
  ).toBe(0);
});

// A later participant failure must undo SQL and runtime before storage-only retry.
test('failed commit restores runtime and both cursors, then one retry publishes once', () => {
  const f = setup();
  const before = f.cursor();
  const accepted = f.accepted();
  const changes = f.changes();
  const next = {
    pending_permission_ask_ids: new Set<string>(),
    pending_user_input_questions: new Map<string, unknown>(),
    answering_request_ids: new Set<string>(),
  };
  const attempt = () =>
    f.producer.save_attempt(
      'c',
      () =>
        f.saved((tx) => tx.run("UPDATE conversations SET model='next' WHERE conversation_id='c'")),
      [field_mutation(f.runtime, 'turn', next)],
    );
  f.fail(true);
  expect(attempt).toThrow('after publication');
  expect(f.runtime.turn).toBeNull();
  expect(f.cursor()).toEqual(before);
  expect(f.accepted()).toEqual(accepted);
  expect(f.attention().signal.working).toBe(false);
  expect(f.changes()).toBe(changes);
  f.fail(false);
  f.saved((tx) => tx.run("UPDATE projects SET name='Renamed' WHERE id='project_other'"));
  expect(f.cursor()).toEqual(before);
  attempt();
  expect(f.runtime.turn).toBe(next);
  expect(f.cursor().sequence).toBe(before.sequence + 1);
  expect(f.accepted().sequence).toBe(String(f.cursor().sequence));
  // Nested synchronous scopes must restore their parent context, not clear it.
  f.producer.save_attempt(
    'c',
    () => {
      expect(() =>
        f.producer.save_attempt(
          'missing',
          () => {
            throw new Error('inner');
          },
          [],
        ),
      ).toThrow('inner');
      f.saved(() => {});
    },
    [field_mutation(f.runtime, 'turn', null)],
  );
  expect(f.attention().signal.working).toBe(false);
});

test('navigation accepts exact replay, rejects gaps/conflicts/stale revisions, and retains tombstones', () => {
  const f = setup();
  f.saved((tx) => tx.run("UPDATE conversations SET model='other' WHERE conversation_id='c'"));
  const batch = f.batches.at(-1)!;
  f.saved((tx) => participateSignal(tx, batch));
  expect(() =>
    f.saved((tx) =>
      participateSignal(
        tx,
        new SignalBatch({
          ...batch,
          associations: [
            {
              owner_kind: 'ticket',
              owner_id: 'different',
              relation: 'current',
              before_conversation_id: null,
              after_conversation_id: 'c',
            },
          ],
        }),
      ),
    ),
  ).toThrow('conflicting Signal batch');
  expect(() =>
    f.saved((tx) =>
      participateSignal(
        tx,
        new SignalBatch({
          ...batch,
          base_cursor: { ...batch.cursor, sequence: batch.cursor.sequence + 1 },
          cursor: { ...batch.cursor, sequence: batch.cursor.sequence + 2 },
        }),
      ),
    ),
  ).toThrow('Signal cursor gap');
  expect(() =>
    f.saved((tx) =>
      participateSignal(
        tx,
        new SignalBatch({
          base_cursor: batch.cursor,
          cursor: { ...batch.cursor, sequence: batch.cursor.sequence + 1 },
          replacements: [],
          associations: [],
          deletions: [
            {
              conversation_id: 'c',
              runtime_epoch: batch.cursor.runtime_epoch,
              conversation_revision: 0,
            },
          ],
        }),
      ),
    ),
  ).toThrow('obsolete Signal conversation fence');
  f.saved((tx) => tx.run("DELETE FROM conversations WHERE conversation_id='c'"));
  expect(
    f.database.read((sql) => sql.get('SELECT * FROM navigation_signal_publications')),
  ).toMatchObject({ conversation_id: 'c', attention: null, conversation_revision: '1' });
});

test('failed install, detach, and reattach fence permits without resetting producer history', () => {
  const f = setup();
  const old = f.producer.capture();
  const invalidated: string[] = [];
  f.producer.watch(old, () => {
    invalidated.push('failed');
    throw new Error('watch failed');
  });
  f.producer.watch(old, () => {
    invalidated.push('observed');
  });
  expect(() =>
    f.producer.attach_signal_publication({
      install: () => {
        throw new Error('install failed');
      },
      participate: participateSignal,
      unavailable: () => {},
    }),
  ).toThrow('install failed');
  f.producer.validate(old);
  expect(invalidated).toEqual([]);
  const empty = new SignalSnapshot({
    installation_id: 'incomplete',
    cursor: f.cursor(),
    values: [],
  });
  expect(() =>
    f.saved((tx) => installSignal(tx, empty, { rebuild: () => {}, finalize: () => {} })),
  ).toThrow('complete conversation set');
  const current = f.attach();
  expect(invalidated).toEqual(['failed', 'observed']);
  expect(() => f.producer.validate(old)).toThrow();
  current.close();
  expect(invalidated).toEqual(['failed', 'observed']);
  f.saved((tx) => tx.run("UPDATE conversations SET model='detached' WHERE conversation_id='c'"));
  const before = f.cursor();
  const replacement = f.attach();
  expect(f.cursor()).toEqual(before);
  expect(f.accepted().sequence).toBe(String(before.sequence));
  expect(replacement.capture_permit().installation_id).not.toBe(old.permit.installation_id);
  expect(() => current.capture_permit()).toThrow('attachment is not active');
  f.producer.validate(f.producer.capture());
  f.revoke();
  const unavailable = f.producer.signal_availability();
  expect(unavailable).toMatchObject({ state: 'unavailable', reason: 'authority_lost' });
  expect(f.producer.signal_availability()).toEqual(unavailable);
  expect(() => replacement.capture_permit()).toThrow('lease closed');
  expect(f.producer.signal_availability().generation).toBe(unavailable.generation + 1);
});
