import { expect, test } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import type { Database } from '../core/database/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { machine_lease_request } from '../machines/fixture.ts';
import { is_ready_for_worker_step } from '../runtime/worker_step_readiness.ts';
import { create, fixture, read } from '../tests/ticket_fixture.ts';
import { now_ms } from './clock.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MachinePresenceService } from './home_presence.ts';
import { tracked_waits } from './data/mailbox.ts';
import { waiting_work } from './waiting_work.ts';

const machine_id = HOME_MACHINE_ID;
const waits = (db: Database) => db.read((sql) => waiting_work(sql, machine_id));
function sleeping_machine(db: Database): MachinePresenceService {
  // The fixture's lease is in the far future, and no later lease could replace it.
  db.write((tx) =>
    tx.run('UPDATE machine_presence SET last_lease_at_ms=? WHERE machine_id=?', [
      now_ms(),
      machine_id,
    ]),
  );
  const mailbox = new SqliteCommandMailbox(db, { machine_id });
  const presence = new MachinePresenceService(db, mailbox, {
    changes: new ChangeSignal(),
    machine_id,
    clock: now_ms,
  });
  presence.fell_asleep();
  return presence;
}
function backlog(db: Database, ticket_id: string, on: boolean) {
  db.write((tx) =>
    tx.run('UPDATE tickets SET is_backlogged=? WHERE id=?', [Number(on), ticket_id]),
  );
}
function message(db: Database, conversation_id: string | null, ticket_id: string, payload = '{}') {
  db.write((tx) =>
    tx.run(
      "INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,target,state,queue_order,attempt_id,payload) VALUES('m',?,'ticket',?,'{}','waiting',1,'a',?)",
      [conversation_id, ticket_id, payload],
    ),
  );
}

test('all work for a sleeping machine waits, and the next lease wakes it', async () => {
  const db = fixture();
  const presence = sleeping_machine(db);
  expect(presence.judgement().presence).toBe('asleep');
  expect(waits(db)).toBe(false);

  const ticket = create(db);
  const ready = () => {
    const current = read(db, ticket.id);
    return db.read((sql) =>
      is_ready_for_worker_step(sql, current, { worker_type_definition: current.workflow }),
    );
  };
  expect(ready()).toBe(false);
  expect(waits(db)).toBe(true);
  backlog(db, ticket.id, true);
  expect(waits(db)).toBe(false);
  backlog(db, ticket.id, false);

  await presence.accept_lease(machine_lease_request());
  expect(presence.is_present()).toBe(true);
  expect(ready()).toBe(true);

  // Messages, notices, open commands and unsent output wait too, but not a message that a Stop holds.
  backlog(db, ticket.id, true);
  expect(waits(db)).toBe(false);
  const clear = () => db.write((tx) => tx.run('DELETE FROM messages'));
  message(db, null, ticket.id);
  expect(waits(db)).toBe(true);
  clear();
  db.write((tx) => tx.run("UPDATE tickets SET conversation_id='c' WHERE id=?", [ticket.id]));
  message(db, 'c', ticket.id);
  expect(waits(db)).toBe(true);
  clear();
  message(db, 'c', ticket.id, '{"stop_unconfirmed":true}');
  expect(waits(db)).toBe(false);

  // The home tries a notice, finds no machine, and tries again some seconds later.
  const notice = (not_before: number) =>
    db.write((tx) =>
      tx.run(
        "INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,summary,state,not_before,created_at,updated_at) VALUES('n','completion_notice','chief','chief','Done.','open',?,0,0) ON CONFLICT(need_key) DO UPDATE SET not_before=excluded.not_before",
        [not_before],
      ),
    );
  const now = Math.floor(now_ms() / 1000);
  notice(now + 4);
  expect(waits(db)).toBe(true);
  notice(now + 300);
  expect(waits(db)).toBe(false);

  // The machine took the start of an agent. A sleep now would break it.
  db.write((tx) =>
    tx.run(
      "INSERT INTO executor_commands(command_id,executor_incarnation,operation,command_json,state,created_at_ms,machine_id) VALUES('s','i','start','{}','delivered',0,?)",
      [machine_id],
    ),
  );
  expect(waits(db)).toBe(true);
  // Its Ticket shows only "working", so the stall checker must see a start without an answer.
  expect(db.read((sql) => tracked_waits(sql, now_ms(), machine_id))).toMatchObject([
    { kind: 'machine_start_unanswered', wait_key: 's', started_at_ms: 0 },
  ]);
  db.write((tx) => tx.run("UPDATE executor_commands SET state='finished'"));
  expect(waits(db)).toBe(false);

  db.write((tx) =>
    tx.run(
      'UPDATE machine_presence SET lease_json=json_set(lease_json,\'$.waiting_conversations\',json(\'[{"conversation_id":"c","oldest_sequence":1}]\')) WHERE machine_id=?',
      [machine_id],
    ),
  );
  expect(waits(db)).toBe(true);
});
