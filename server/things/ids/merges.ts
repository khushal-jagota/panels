import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Change, Line, Stopped, Thing, Writer } from '../contracts.ts';

export const MERGE_WRITER = 'merges';

const leads_to = (sql: ReadSql, { kind, id }: Thing): string | null =>
  sql.get<{ leads_to: string }>('SELECT leads_to FROM thing_merges WHERE kind=? AND thing_id=?', [
    kind,
    id,
  ])?.leads_to ?? null;

/** The thing that stays, after all merges. */
export function thing_that_stays(sql: ReadSql, thing: Thing): Thing {
  let { id } = thing;
  for (let next: string | null = id; next !== null; next = leads_to(sql, { ...thing, id }))
    id = next;
  return { kind: thing.kind, id };
}
/** This thing, and each one that became one with it. */
export function ids_that_lead_to(sql: ReadSql, { kind, id }: Thing): string[] {
  return sql
    .all<{ id: string }>(
      `WITH RECURSIVE same(id) AS (
         SELECT ? UNION SELECT m.thing_id FROM same s
         JOIN thing_merges m ON m.kind=? AND m.leads_to=s.id
       ) SELECT id FROM same`,
      [id, kind],
    )
    .map((row) => row.id);
}
/** The change that makes two things one. The id of `old` then leads to `stays`. */
export function becomes_one(number: number, old: Thing, stays: Thing): Change<string> {
  return {
    number,
    writer: MERGE_WRITER,
    about: [
      { kind: old.kind, id: old.id, part: null, field: 'leads_to' },
      { kind: stays.kind, id: stays.id, part: null, field: null },
    ],
    saw: null,
    wants: stays.id,
  };
}

function stopped(sql: ReadSql, { about, saw, wants }: Change<string>): Stopped<string> | null {
  const [old, stays] = about as readonly Thing[];
  const now = leads_to(sql, old);
  if (now !== saw) return { is: 'changed_since', now };
  if (old.kind !== stays.kind) return { is: 'refused', why: 'Two kinds cannot become one thing.' };
  if (wants !== null && thing_that_stays(sql, { kind: old.kind, id: wants }).id === old.id)
    return { is: 'refused', why: 'The other one already leads to this one.' };
  return null;
}
export const merge_writer = (read: <T>(work: (sql: ReadSql) => T) => T): Writer<string> => ({
  check: async (_by, changes) =>
    read((sql) => {
      const answers = new Map<number, Stopped<string>>();
      for (const group of groups(changes).values())
        stop_group(answers, group, (one) => stopped(sql, one));
      return changes.map(({ number }) => answers.get(number) ?? { is: 'clear' });
    }),
  write(tx, _act, changes) {
    const answers = new Map<number, Stopped<string>>();
    const lines: Line<string>[] = [];
    for (const group of groups(changes).values()) {
      // Each change can depend on the one before, as when A becomes B and B becomes C.
      const written: Line<string>[] = [];
      const undone = new Error('a change of this group stopped');
      try {
        tx.savepoint((inner) => {
          const stops = stop_group(answers, group, (change) => {
            const no = stopped(inner, change);
            if (no === null) written.push(write_one(inner, change));
            return no;
          });
          if (stops) throw undone;
        });
        lines.push(...written);
      } catch (error) {
        if (error !== undone) throw error;
      }
    }
    const things = lines.flatMap(({ about }) => about.map(({ kind, id }) => ({ kind, id })));
    return { stopped: answers, lines, things };
  },
  outside: { no: 'Only this home knows which things are one.' },
});

function write_one(tx: TransactionSql, change: Change<string>): Line<string> {
  const { number, saw: before, wants: after } = change;
  const about = change.about as Line['about'];
  const { kind, id } = about[0]!;
  if (after === null) tx.run('DELETE FROM thing_merges WHERE kind=? AND thing_id=?', [kind, id]);
  else
    tx.run(
      `INSERT INTO thing_merges(kind,thing_id,leads_to) VALUES (?,?,?)
       ON CONFLICT(kind,thing_id) DO UPDATE SET leads_to=excluded.leads_to`,
      [kind, id, after],
    );
  return { change: number, what: 'changed', about, before, after };
}
const groups = (changes: readonly Change<string>[]): Map<string | number, Change<string>[]> =>
  Map.groupBy(changes, ({ number, together }) => together ?? number);
/** If one change stops, each other one of the group answers `stays`. */
function stop_group(
  answers: Map<number, Stopped<string>>,
  group: readonly Change<string>[],
  stop: (change: Change<string>) => Stopped<string> | null,
): boolean {
  for (const change of group) {
    const no = stop(change);
    if (no === null) continue;
    const why = `It goes in only together with change ${change.number}.`;
    for (const { number } of group) answers.set(number, { is: 'stays', why });
    answers.set(change.number, no);
    return true;
  }
  return false;
}
