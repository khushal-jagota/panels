/** Finds the finished work in which the User said something, in the private copy. */
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { Work } from '../../learning/contracts.ts';
import { read_day_work, read_ticket_work } from '../../learning/records.ts';
import { local_time } from '../../night.ts';

export interface PastWork {
  readonly kind: 'ticket' | 'day';
  readonly subject_id: string;
  readonly moment: string;
  /** When the User said the last word of it. */
  readonly at: number;
  readonly date: string;
  readonly title: string;
  readonly worker_type: string | null;
  readonly messages: number;
  readonly words: number;
}
const row_of = (
  work: Work,
  { kind, subject_id, moment }: Pick<PastWork, 'kind' | 'subject_id' | 'moment'>,
): PastWork[] =>
  work.said.length === 0
    ? []
    : [
        {
          kind,
          subject_id,
          moment,
          at: work.said.at(-1)!.at,
          date: work.date,
          title: work.title,
          worker_type: work.worker_type,
          messages: work.said.length,
          words: work.said.reduce((sum, { text }) => sum + text.trim().split(/\s+/).length, 0),
        },
      ];

/** Oldest words first, so that a newer view wins. */
export function past_work(sql: ReadSql, time_zone: string): PastWork[] {
  const tickets = sql
    .all<{ id: string; done_at: number }>(
      'SELECT id,done_at FROM tickets WHERE done_at IS NOT NULL ORDER BY id',
    )
    .flatMap(({ id, done_at }) =>
      row_of(read_ticket_work(sql, id, time_zone), {
        kind: 'ticket',
        subject_id: id,
        moment: String(done_at),
      }),
    );
  const spoken = sql.all<{ manager_id: string; at: number }>(
    `SELECT DISTINCT h.owner_id AS manager_id, e.created_at AS at FROM conversation_history_catalog h
     JOIN conversation_events e USING(conversation_id)
     WHERE h.owner_kind='manager' AND e.kind IN ('prompt','user_input_answered')`,
  );
  const days = new Map<string, { manager_id: string; date: string }>();
  for (const { manager_id, at } of spoken) {
    const { date } = local_time(new Date(at * 1000), time_zone);
    days.set(`${manager_id} ${date}`, { manager_id, date });
  }
  const talks = [...days.values()].flatMap(({ manager_id, date }) =>
    row_of(read_day_work(sql, manager_id, date, time_zone), {
      kind: 'day',
      subject_id: manager_id,
      moment: date,
    }),
  );
  return [...tickets, ...talks].sort(
    (a, b) => a.at - b.at || a.subject_id.localeCompare(b.subject_id),
  );
}
