import { isDeepStrictEqual } from 'node:util';
import type { ReadAccess, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Change, Line, Stopped, Viewer, Writer } from '../../things/index.ts';

const kinds = {
  works_at: { forward: 'Works at', reverse: 'Employees', carries_messages: true },
  deal: { forward: 'Deals', reverse: 'People', carries_messages: true },
  sister: { forward: 'Sister of', reverse: 'Sister of', carries_messages: false },
};
type CustomKind = { forward: string; reverse: string; carries_messages: boolean };
export type Tie = {
  id: string;
  from: string;
  to: string;
  kind: keyof typeof kinds | CustomKind;
  start?: string;
  end?: string;
  note?: string;
};

function definition(kind: Tie['kind']) {
  return typeof kind === 'string' ? kinds[kind] : kind;
}

type Row = {
  id: string;
  from_page: string;
  to_page: string;
  kind_json: string;
  start_day: string | null;
  end_day: string | null;
  note: string | null;
};
function tie(row: Row): Tie {
  const result: Tie = {
    id: row.id,
    from: row.from_page,
    to: row.to_page,
    kind: JSON.parse(row.kind_json),
  };
  if (row.start_day !== null) result.start = row.start_day;
  if (row.end_day !== null) result.end = row.end_day;
  if (row.note !== null) result.note = row.note;
  return result;
}

// Placing needs the entire history to resolve a missing start after a previous job.
export function ties_of(sql: ReadSql, _viewer: Viewer, page: string) {
  return sql
    .all<Row>('SELECT * FROM people_ties WHERE from_page=? OR to_page=?', [page, page])
    .map((row) => {
      const value = tie(row);
      const kind = definition(value.kind);
      const label = value.from === page ? kind.forward : kind.reverse;
      const placement = !kind.carries_messages
        ? 'other'
        : value.kind === 'works_at'
          ? 'works_at'
          : 'carries_messages';
      return { tie: value, label, placement: { ...value, kind: placement } } as const;
    });
}

function day(value: string) {
  const time = Date.parse(value);
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(time) &&
    new Date(time).toISOString().startsWith(value)
  );
}

function valid(value: Tie) {
  const kind = definition(value.kind);
  return (
    value.id &&
    value.from &&
    value.to &&
    kind?.forward &&
    kind.reverse &&
    typeof kind.carries_messages === 'boolean' &&
    (value.start === undefined || day(value.start)) &&
    (value.end === undefined || day(value.end)) &&
    (!value.start || !value.end || value.start <= value.end)
  );
}

function about(saw: Tie | null, wants: Tie | null) {
  const pages = new Set([saw, wants].flatMap((t) => (t ? [t.from, t.to] : [])));
  return [...pages].map((id) => ({ kind: 'page', id, field: (wants ?? saw)!.id }));
}

export function tie_change(number: number, saw: Tie | null, wants: Tie | null): Change<Tie> {
  return { number, writer: 'people.ties', about: about(saw, wants), saw, wants };
}

function check_one(
  sql: ReadSql,
  change: Change<Tie>,
  pending: Map<string, Tie | null>,
): Stopped<Tie> | undefined {
  const { saw, wants, way_back } = change;
  const id = (wants ?? saw)?.id;
  if (
    !id ||
    (saw && saw.id !== id) ||
    (wants && !valid(wants)) ||
    !isDeepStrictEqual(new Set(change.about), new Set(about(saw, wants)))
  )
    return { is: 'refused', why: 'Give the tie and its pages with valid dates.' };
  if (way_back?.is === 'restore' && (saw?.kind === 'works_at' || wants?.kind === 'works_at'))
    return { is: 'stays', why: 'Restore keeps companies.' };
  if (!pending.has(id)) {
    const row = sql.get<Row>('SELECT * FROM people_ties WHERE id=?', [id]);
    pending.set(id, row ? tie(row) : null);
  }
  const now = pending.get(id)!;
  if (!isDeepStrictEqual(now, saw)) return { is: 'changed_since', now };
  pending.set(id, wants);
}

function save(tx: TransactionSql, change: Change<Tie>): Line<Tie> {
  const { saw, wants, together, number, way_back } = change;
  if (!wants) tx.run('DELETE FROM people_ties WHERE id=?', [saw!.id]);
  else
    tx.run(
      `INSERT INTO people_ties(id,from_page,to_page,kind_json,start_day,end_day,note)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET from_page=excluded.from_page,
    to_page=excluded.to_page,kind_json=excluded.kind_json,start_day=excluded.start_day,
    end_day=excluded.end_day,note=excluded.note`,
      [
        wants.id,
        wants.from,
        wants.to,
        JSON.stringify(wants.kind),
        wants.start ?? null,
        wants.end ?? null,
        wants.note ?? null,
      ],
    );
  return {
    change: number,
    what: !wants ? 'deleted' : saw ? 'changed' : way_back ? 'brought_back' : 'made',
    about: about(saw, wants),
    before: saw,
    after: wants,
    ...(together !== undefined ? { together } : {}),
  };
}

function review(sql: ReadSql, changes: readonly Change<Tie>[]) {
  const groups = Map.groupBy(changes, (c) => c.together ?? c.number);
  const stopped = new Map<number, Stopped<Tie>>();
  const accepted: Change<Tie>[] = [];
  const pending = new Map<string, Tie | null>();
  for (const group of groups.values()) {
    const local = new Map<string, Tie | null>();
    for (const change of group) {
      const id = (change.wants ?? change.saw)?.id;
      if (id && !local.has(id) && pending.has(id)) local.set(id, pending.get(id)!);
      const result = check_one(sql, change, local);
      if (result) stopped.set(change.number, result);
    }
    if (group.some((c) => stopped.has(c.number))) {
      for (const { number } of group)
        if (!stopped.has(number))
          stopped.set(number, { is: 'refused', why: 'Another change in this group stopped.' });
    } else {
      accepted.push(...group);
      for (const [id, value] of local) pending.set(id, value);
    }
  }
  return { stopped, accepted };
}

export function tie_writer(db: ReadAccess): Writer<Tie> {
  return {
    outside: { no: 'Ties stay in People.' },
    async check(_by, changes) {
      const { stopped } = db.read((sql) => review(sql, changes));
      return changes.map((c) => stopped.get(c.number) ?? { is: 'clear' as const });
    },
    write(tx, _act, changes) {
      const { stopped, accepted } = review(tx, changes);
      const lines = accepted.map((change) => save(tx, change));
      const ids = new Set(lines.flatMap((line) => line.about.map((a) => a.id)));
      return { stopped, lines, things: [...ids].map((id) => ({ kind: 'page', id })) };
    },
  };
}
