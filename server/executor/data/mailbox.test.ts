import { read_cancellations, record_cancellation } from '../../conversation/cancellations.ts';
import { CHIEF, OWNER } from '../../core/contracts.ts';
/**
 * Risk: The home refused an executor's empty model list answer as malformed, which happened on 17
 * November 2026.
 */
import { expect, test } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { SqliteCommandMailbox } from '../home_mailbox.ts';
import { ExecutorStore } from './runs.ts';
import {
  insert_child_command,
  insert_model_list_request,
  insert_work_move_request,
  is_waiting,
  read_fetch_rows,
  prepare_fetch,
  fetch,
  record,
  settled_row,
} from './mailbox.ts';

test('an empty model list answer is recorded', () => {
  const database = fixture();
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const command = database.write((tx) => {
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      incarnation,
    ]);
    return insert_model_list_request(
      tx,
      { backend_key: 'claude', refresh: false },
      1,
      ORIGINAL_MAC_MACHINE_ID,
    );
  });
  const result = database.write((tx) =>
    record(
      tx,
      incarnation,
      [{ command_id: command.command_id, model_list: null, child_outcome: null }],
      2,
      ORIGINAL_MAC_MACHINE_ID,
    ),
  );
  expect(result.reply).toEqual({ recorded: [command.command_id], rejected: [] });
  expect(
    database.read((sql) =>
      sql.get('SELECT state FROM executor_commands WHERE command_id=?', [command.command_id]),
    ),
  ).toEqual({ state: 'finished' });
});

test('a poll keeps the order of work whose number the machine passed, and a childless move inspection retains its proof', async () => {
  const database = fixture();
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const command = database.write((tx) => {
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      incarnation,
    ]);
    return insert_work_move_request(
      tx,
      { owner_kind: 'ticket', owner_id: 't_01234567' },
      1,
      ORIGINAL_MAC_MACHINE_ID,
    );
  });
  const second = database.write((tx) =>
    insert_work_move_request(
      tx,
      { owner_kind: 'ticket', owner_id: 't_89abcdef' },
      1,
      ORIGINAL_MAC_MACHINE_ID,
    ),
  );
  // A restored home can give work a number that the machine already passed.
  const mailbox = new SqliteCommandMailbox(database, {
    clock: () => 2,
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  });
  const identity = { executor_incarnation: incarnation } as Parameters<typeof mailbox.poll>[0];
  const passed = command.command_sequence;
  mailbox.replacing = (current) => current === incarnation;
  expect((await mailbox.poll(identity, passed, 0)).commands).toEqual([]);
  expect(database.read((sql) => is_waiting(sql, command.command_id))).toBe(true);
  mailbox.replacing = () => false;
  const polled = await mailbox.poll(identity, passed, 0);
  expect(polled.commands).toEqual([
    { ...command, command_sequence: passed + 2 },
    { ...second, command_sequence: passed + 3 },
  ]);
  expect(mailbox.high_sequence()).toBe(passed + 3);
  const proof = { published_branch: 'ticket/published', published_revision: 'a'.repeat(40) };
  const outcome = { command_id: command.command_id, work_move_result: { proof, error: null } };
  const recorded = database.write((tx) =>
    record(tx, incarnation, [outcome], 3, ORIGINAL_MAC_MACHINE_ID),
  );
  expect(recorded.reply).toEqual({ recorded: [command.command_id], rejected: [] });
  expect(
    database.read((sql) => settled_row(sql, command.command_id))?.result?.work_move_result,
  ).toEqual({ proof, error: null });
});

/** Only the newest prompt of the run's own child and turn counts, while that turn has no answer. */
function expect_pending_prompt_of_its_own_turn() {
  const database = fixture();
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const command = (
    command_id: string,
    options: { child_id?: string; turn?: number; operation?: string; state?: string } = {},
  ) => {
    const { child_id = 'child', turn = 2, operation = 'write_prompt', state = 'waiting' } = options;
    const content = [{ text: command_id }];
    const child_command = {
      command_id,
      child: { executor_incarnation: incarnation, child_id, conversation_id: 'c' },
      turn: { conversation_id: 'c', turn_number: turn },
      operation: 'write_prompt',
      arguments: {
        kind: 'write_prompt',
        content,
        sender_content: content,
        sender_label: 'Invented',
        mode: 'queue',
      },
    };
    database.write((tx) =>
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id,outcome_json) VALUES(?,?,?,'c',?,?,?,?,1,?,?)",
        [
          command_id,
          incarnation,
          operation,
          child_id,
          turn,
          JSON.stringify({
            command_id,
            command_sequence: 1,
            created_at_vps_ms: 1,
            child_command,
          }),
          state,
          ORIGINAL_MAC_MACHINE_ID,
          state === 'withdrawn'
            ? '{"child_outcome":{"result":{"reason":"executor_process_replaced"}}}'
            : null,
        ],
      ),
    );
  };
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,access,workspace_folder,created_at) VALUES('c','claude','full','/invented',0)",
    );
    tx.run(
      "INSERT INTO machine_runs(conversation_id,executor_incarnation,child_id,principal_kind,principal_id,turn_number,delivery_uncertain,stop_state,machine_id) VALUES('c',?,'child','conversation','c',2,1,'open',?)",
      [incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run(
      "INSERT INTO conversation_lifecycle_facts(conversation_id,kind,identity,turn_number,operation,status) VALUES('c','turn','turn:2',2,'prompt','intent'),('c','attempt','prompt:2',2,'prompt','intent')",
    );
  });
  const store = new ExecutorStore(database, ORIGINAL_MAC_MACHINE_ID);
  const found = () => {
    const [run] = store.retained_runs({ conversation_id: 'c' });
    expect(store.retained_runs('open')).toEqual([run]);
    expect(store.retained_runs()).toEqual([run]);
    return [run!.pending_prompt?.command_id ?? null, run!.prompt_never_taken];
  };
  command('other-turn', { turn: 1 });
  command('other-child', { child_id: 'old-child' });
  command('steer', { operation: 'steer' });
  command('cancel', { operation: 'cancel_running_turn' });
  expect(found()).toEqual([null, false]);
  command('first');
  command('newest', { state: 'withdrawn' });
  command('later-turn', { turn: 3 });
  expect(found()).toEqual(['newest', true]);
  for (const kind of ['turn', 'attempt']) {
    const set = (status: string) =>
      database.write((tx) =>
        tx.run('UPDATE conversation_lifecycle_facts SET status=? WHERE kind=?', [status, kind]),
      );
    set(kind === 'turn' ? 'running' : 'accepted');
    expect(found()).toEqual([null, false]);
    set('intent');
  }
  expect(found()).toEqual(['newest', true]);
}

test('the mailbox withdraws obsolete delivery and retains the exact cancellation results', async () => {
  const database = fixture();
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const child = { executor_incarnation: incarnation, child_id: 'child', conversation_id: 'core' };
  const command = {
    command_id: 'stale-command',
    command_sequence: 1,
    created_at_vps_ms: 1,
    child_command: {
      command_id: 'stale-command',
      child,
      operation: 'write_prompt',
      turn: { conversation_id: 'core', turn_number: 1 },
      arguments: {
        kind: 'write_prompt',
        content: [{ piece: 'text', text: 'old input' }],
        sender_content: [{ piece: 'text', text: 'old input' }],
        sender_label: 'Owner',
        sender_message_count: 1,
        mode: 'queue',
        model_change: null,
        reasoning_effort_change: null,
        reasoning_effort_is_set: false,
        automatic_compaction: false,
      },
      file_dependencies: [],
    },
  };
  database.write((tx) => {
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      incarnation,
    ]);
    tx.run(
      "INSERT INTO messages(message_order,message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES(1,'submission','conversation','core','core','{}','{}','sending','new-attempt')",
    );
    tx.run(
      "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES('stale-command',?,'write_prompt','core','child',1,?,'waiting',1,?)",
      [incarnation, JSON.stringify(command), ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run("INSERT INTO message_commands VALUES('stale-command',1,'old-attempt')");
  });
  const prepared = await prepare_fetch(
    database.read((sql) => read_fetch_rows(sql, incarnation, 0, ORIGINAL_MAC_MACHINE_ID)),
  );
  const polled = database.write((tx) =>
    fetch(tx, incarnation, 0, 2, 2, prepared, ORIGINAL_MAC_MACHINE_ID),
  );
  expect(polled?.reply?.commands).toEqual([]);
  expect(
    database.read((sql) => settled_row(sql, 'stale-command'))?.result?.child_outcome,
  ).toMatchObject({ disposition: 'refused', result: { reason: 'delivery_withdrawn' } });

  const turn = command.child_command.turn;
  database.write((tx) =>
    tx.run(
      "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,?,?,'chief','chief',0)",
      [incarnation, child.child_id, child.conversation_id],
    ),
  );
  const a = record_cancellation(
    database,
    turn,
    child,
    'cancel',
    {
      reason: 'explicit_interrupt',
      principal: OWNER,
    },
    1,
  );
  const b = record_cancellation(
    database,
    turn,
    child,
    'cancel',
    {
      reason: 'ticket_sent_back',
      principal: CHIEF,
      subsystem: 'worker_mover',
    },
    2,
  );
  for (const attempt of [a, b]) {
    const placed = database.write((tx) =>
      insert_child_command(
        tx,
        {
          ...attempt.command!,
          child,
          operation: 'cancel_running_turn',
          arguments: { kind: 'cancel_running_turn' },
          file_dependencies: [],
        },
        3,
        ORIGINAL_MAC_MACHINE_ID,
      ),
    );
    expect(placed).toHaveProperty('command_sequence');
  }
  const diagnostics = () => database.read((sql) => read_cancellations(sql, 'core', 10, 0));
  expect(diagnostics().map((attempt) => attempt.outcome)).toEqual(['pending', 'pending']);
  const outcome = (command_id: string, disposition: 'refused' | 'uncertain' | 'succeeded') => ({
    command_id,
    child_outcome: { command_id, child, disposition, result: { private_detail: 'sensitive' } },
  });
  const wrong_child = outcome(a.id, 'succeeded');
  wrong_child.child_outcome.child = { ...child, child_id: 'not-this-child' };
  expect(
    database.write((tx) => record(tx, incarnation, [wrong_child], 4, ORIGINAL_MAC_MACHINE_ID)).reply
      .rejected,
  ).toEqual([{ command_id: a.id, reason: 'malformed_result' }]);
  database.write((tx) =>
    record(
      tx,
      incarnation,
      [outcome(a.id, 'refused'), outcome(b.id, 'uncertain')],
      5,
      ORIGINAL_MAC_MACHINE_ID,
    ),
  );
  const settled = diagnostics();
  expect(settled).toEqual([
    expect.objectContaining({
      command_id: b.id,
      principal_id: 'chief',
      turn_number: 1,
      outcome: 'uncertain',
    }),
    expect.objectContaining({
      command_id: a.id,
      principal_id: 'owner',
      turn_number: 1,
      outcome: 'failed',
    }),
  ]);
  expect(JSON.stringify(settled)).not.toContain('sensitive');
  database.write((tx) =>
    record(tx, incarnation, [outcome(a.id, 'succeeded')], 6, ORIGINAL_MAC_MACHINE_ID),
  );
  expect(diagnostics()).toEqual(settled);

  const legacy_id = 'legacy-cancel';
  database.write((tx) =>
    insert_child_command(
      tx,
      {
        command_id: legacy_id,
        child,
        turn,
        operation: 'cancel_running_turn',
        arguments: { kind: 'cancel_running_turn' },
        file_dependencies: [],
      },
      7,
      ORIGINAL_MAC_MACHINE_ID,
    ),
  );
  database.write((tx) =>
    record(tx, incarnation, [outcome(legacy_id, 'succeeded')], 8, ORIGINAL_MAC_MACHINE_ID),
  );
  expect(diagnostics().find((attempt) => attempt.command_id === legacy_id)).toMatchObject({
    reason: null,
    principal_id: null,
    subsystem: null,
    outcome: 'succeeded',
  });
  expect_pending_prompt_of_its_own_turn();
});
