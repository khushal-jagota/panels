// Risk: a turn that starts ahead of the step opener, such as a person's message, takes the
// attempt. Its failure then errors a step that never ran, and its end parks the attempt as
// waiting while the opener is still held. The behavior suite cannot hold the opener behind a
// running turn, so this drives the report directly against real SQLite.
import { expect, test } from 'vitest';
import { report_ticket_turns } from '../tickets/turn_reports.ts';
import { LIFECYCLE_CONTRACT_VERSION } from '../conversation/record/lifecycle.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { fixture, create, start_step, now } from './ticket_fixture.ts';

const transition = {
  conversation_id: 'conv',
  receipt_sequences: [],
  contract_version: LIFECYCLE_CONTRACT_VERSION,
} as const;
function report(tx: TransactionSql, turn_number: number, status: string) {
  tx.run(
    "INSERT OR REPLACE INTO conversation_lifecycle_facts VALUES('conv','turn',?,?,'turn',?,NULL)",
    [String(turn_number), turn_number, status],
  );
  report_ticket_turns(tx, transition, now);
}

test('a turn follows the attempt only once the opener reached the conversation, and an asked-for stop waits', () => {
  const db = fixture();
  const ticket = create(db);
  start_step(db, ticket.id);
  const attempt = () =>
    db.read((sql) =>
      sql.get<{ state: string; turn_number: number | null; opener_message_id: string }>(
        "SELECT state,turn_number,opener_message_id FROM ticket_step_attempts WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      ),
    )!;
  db.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('conv','codex','/','full',0)",
    );
    tx.run("UPDATE tickets SET conversation_id='conv' WHERE id=?", [ticket.id]);
  });
  // A person's turn runs and fails before the opener arrives: the attempt does not move.
  db.write((tx) => report(tx, 1, 'running'));
  db.write((tx) => report(tx, 1, 'failed'));
  expect(attempt()).toMatchObject({ state: 'active', turn_number: null });
  // An uncertain outcome shares the opener's sender index but is not a receipt.
  db.write((tx) =>
    tx.run(
      "INSERT INTO conversation_events VALUES('conv',1,'prompt_delivery_uncertain',json_object('sender_message_id',?),0)",
      [attempt().opener_message_id],
    ),
  );
  db.write((tx) => report(tx, 2, 'running'));
  expect(attempt().turn_number).toBeNull();
  // The opener's own turn takes the attempt, and its end makes the attempt wait.
  db.write((tx) =>
    tx.run(
      "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('conv',2,'prompt',json_object('sender_message_id',?),0)",
      [attempt().opener_message_id],
    ),
  );
  db.write((tx) => report(tx, 2, 'running'));
  expect(attempt()).toMatchObject({ state: 'active', turn_number: 2 });
  db.write((tx) => report(tx, 2, 'completed'));
  expect(attempt()).toMatchObject({ state: 'waiting', turn_number: 2 });
  asked_for_stop_and_steered_opener();
});

// Fault: a stop that someone asked for resumed the Worker. The report reads the recorded cancel.
// A steer can also deliver the opener where no turn is on record.
function asked_for_stop_and_steered_opener() {
  const db = fixture();
  const ticket = create(db);
  start_step(db, ticket.id);
  const attempts = () =>
    db.read((sql) =>
      sql.all<{ state: string; turn_number: number | null; opener_message_id: string }>(
        'SELECT state,turn_number,opener_message_id FROM ticket_step_attempts WHERE ticket_id=? ORDER BY attempt_id',
        [ticket.id],
      ),
    );
  const attempt_fact = (
    tx: TransactionSql,
    turn_number: number,
    operation: string,
    status: string,
  ) =>
    tx.run("INSERT INTO conversation_lifecycle_facts VALUES('conv','attempt',?,?,?,?,NULL)", [
      `${operation}-${turn_number}`,
      turn_number,
      operation,
      status,
    ]);
  db.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('conv','codex','/','full',0)",
    );
    tx.run("UPDATE tickets SET conversation_id='conv' WHERE id=?", [ticket.id]);
    tx.run(
      "INSERT INTO conversation_events VALUES('conv',1,'prompt',json_object('sender_message_id',?),0)",
      [
        tx.get<{ opener_message_id: string }>(
          'SELECT opener_message_id FROM ticket_step_attempts WHERE ticket_id=?',
          [ticket.id],
        )!.opener_message_id,
      ],
    );
    attempt_fact(tx, 1, 'steer', 'injected');
    report_ticket_turns(tx, transition, now);
  });
  expect(attempts()).toMatchObject([{ state: 'active', turn_number: 1 }]);
  db.write((tx) => attempt_fact(tx, 1, 'cancel', 'accepted'));
  db.write((tx) => report(tx, 1, 'interrupted'));
  expect(attempts()).toMatchObject([{ state: 'waiting', turn_number: 1 }]);
  // The cancel belongs to turn 1. It must not hide that turn 2 was cut off.
  db.write((tx) => report(tx, 2, 'running'));
  db.write((tx) => report(tx, 2, 'interrupted'));
  expect(attempts()).toMatchObject([{ state: 'closed' }, { state: 'queued' }]);
}
