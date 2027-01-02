import { randomUUID } from 'node:crypto';
import type { Clock } from '../core/clock.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { SlotParticipant } from '../measure_sources/participants.ts';
import {
  enqueue_reminder,
  withdraw_reminder,
  type ReminderNotification,
} from '../notifications/reminders.ts';
import type { Person } from '../shared/identity.ts';
import type { Thing } from '../shared/thing_address.ts';

export interface Entry {
  readonly name: string;
  readonly thing: Thing;
  readonly person: Person;
  /** Unix seconds. */
  readonly at: number;
}

export interface ReminderPart {
  still_counts(entry: Entry): Promise<ReminderNotification | null>;
  /** After sending or skipping, give the next occurrence, if any. */
  went_out(tx: TransactionSql, entry: Entry): Pick<Entry, 'name' | 'at'> | null;
}

/** Names are unique across the home, including the occurrence and recipient. */
export function due(
  tx: TransactionSql,
  name: string,
  thing: Thing,
  person: Person,
  at: number,
): void {
  withdraw_reminder(tx, name);
  save_entry(tx, { name, thing, person, at });
}

function save_entry(tx: TransactionSql, { name, thing, person, at }: Entry) {
  tx.run(
    `INSERT INTO due_entries(name,kind,thing_id,person_id,at,revision) VALUES(?,?,?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, thing_id=excluded.thing_id,
       person_id=excluded.person_id, at=excluded.at, revision=excluded.revision`,
    [name, thing.kind, thing.id, person.id, at, randomUUID()],
  );
}

export function over(tx: TransactionSql, name: string): void {
  tx.run('DELETE FROM due_entries WHERE name=?', [name]);
  withdraw_reminder(tx, name);
}

interface Row {
  name: string;
  kind: string;
  thing_id: string;
  person_id: string;
  at: number;
  revision: string;
}

export function reminder_clock(
  parts: ReadonlyMap<string, ReminderPart>,
  admission?: WriteAdmission,
): SlotParticipant {
  const running = new Map<string, Promise<void>>();
  let stopped = false;

  async function check(database: Database, clock: Clock, row: Row, part: ReminderPart) {
    const entry: Entry = {
      name: row.name,
      thing: { kind: row.kind, id: row.thing_id },
      person: { kind: 'person', id: row.person_id },
      at: row.at,
    };
    const notice = await part.still_counts(entry);
    if (stopped) return;
    const lease = admission?.lease('save');
    try {
      if (lease && !lease.admitted) return;
      database.write((tx) => {
        // An edit can replace even an identical entry while the part reads its source.
        if (
          !tx.run('DELETE FROM due_entries WHERE name=? AND revision=?', [row.name, row.revision])
            .changes
        )
          return;
        if (notice) enqueue_reminder(tx, row.person_id, row.name, notice, clock.nowUnix());
        const next = part.went_out(tx, entry);
        if (next) save_entry(tx, { ...entry, name: next.name, at: next.at });
      });
    } finally {
      lease?.release();
    }
  }

  return {
    start() {},
    poll(database, clock) {
      if (stopped || !parts.size) return;
      const rows = database.read((sql) =>
        sql.all<Row>('SELECT * FROM due_entries WHERE at<=? ORDER BY at', [clock.nowUnix()]),
      );
      for (const row of rows) {
        const part = parts.get(row.kind);
        if (!part || running.has(row.revision)) continue;
        const task = check(database, clock, row, part)
          .catch((error) => console.error('Reminder check failed', row.kind, error))
          .finally(() => running.delete(row.revision));
        running.set(row.revision, task);
      }
    },
    stop() {
      stopped = true;
    },
    async settled() {
      await Promise.all(running.values());
    },
  };
}
