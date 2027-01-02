import { isDeepStrictEqual } from 'node:util';
import type { ReadAccess, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { About, Change, Line, Stopped, Viewer, Writer } from '../../things/index.ts';

const builtins = {
  works_at: { forward: 'Works at', reverse: 'Employees', carries_messages: true },
  deal: { forward: 'Deals', reverse: 'People', carries_messages: true },
  sister: { forward: 'Sister of', reverse: 'Sister of', carries_messages: false },
};
export type TieKind = { id: string; forward: string; reverse: string; carries_messages: boolean };
export type Tie = {
  id: string;
  from: string;
  to: string;
  kind: string;
  start?: string;
  end?: string;
  note?: string;
};

type Value = Tie | TieKind;

function definitions(sql: ReadSql) {
  const kinds = new Map<string, TieKind>(
    Object.entries(builtins).map(([id, kind]) => [id, { id, ...kind }]),
  );
  for (const row of sql.all<Omit<TieKind, 'carries_messages'> & { carries_messages: number }>(
    'SELECT * FROM people_tie_kinds',
  )) {
    kinds.set(row.id, { ...row, carries_messages: Boolean(row.carries_messages) });
  }
  return kinds;
}

export function tie_kinds(sql: ReadSql, _viewer: Viewer): TieKind[] {
  return [...definitions(sql).values()];
}

type Row = {
  id: string;
  from_page: string;
  to_page: string;
  kind_id: string;
  start_day: string | null;
  end_day: string | null;
  note: string | null;
};
function tie(row: Row): Tie {
  const result: Tie = {
    id: row.id,
    from: row.from_page,
    to: row.to_page,
    kind: row.kind_id,
  };
  if (row.start_day !== null) result.start = row.start_day;
  if (row.end_day !== null) result.end = row.end_day;
  if (row.note !== null) result.note = row.note;
  return result;
}

// Placing needs the entire history to resolve a missing start after a previous job.
export function ties_of(sql: ReadSql, _viewer: Viewer, page: string) {
  const kinds = definitions(sql);
  return sql
    .all<Row>('SELECT * FROM people_ties WHERE from_page=? OR to_page=?', [page, page])
    .map((row) => {
      const value = tie(row);
      const kind = kinds.get(value.kind)!;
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
  return (
    value.id &&
    value.from &&
    value.to &&
    value.kind &&
    (value.start === undefined || day(value.start)) &&
    (value.end === undefined || day(value.end)) &&
    (!value.start || !value.end || value.start <= value.end)
  );
}

function about(saw: Value | null, wants: Value | null): About[] {
  const value = wants ?? saw;
  if (!value) return [];
  if (!('kind' in value)) return [{ kind: 'tie_kind', id: value.id, field: null }];
  const pages = new Set([saw, wants].flatMap((t) => (t && 'kind' in t ? [t.from, t.to] : [])));
  return [...pages].map((id) => ({ kind: 'page', id, field: value.id }));
}

export function tie_change<T extends Value>(
  number: number,
  saw: T | null,
  wants: T | null,
): Change<T> {
  return { number, writer: 'people.ties', about: about(saw, wants), saw, wants };
}

type State = { kinds: Map<string, TieKind>; ties: Map<string, Tie | null> };

function used(sql: ReadSql, ties: State['ties'], id: string) {
  for (const t of ties.values()) if (t?.kind === id) return true;
  return sql
    .all<{ id: string }>('SELECT id FROM people_ties WHERE kind_id=?', [id])
    .some((row) => !ties.has(row.id));
}

function check_one(sql: ReadSql, change: Change<Value>, state: State): Stopped<Value> | undefined {
  const { saw, wants, way_back } = change;
  const value = wants ?? saw;
  if (
    !value?.id ||
    (saw && (saw.id !== value.id || 'kind' in saw !== 'kind' in value)) ||
    !isDeepStrictEqual(new Set(change.about), new Set(about(saw, wants)))
  )
    return { is: 'refused', why: 'Identify the same tie or kind throughout the change.' };
  const { id } = value;
  if (!('kind' in value)) {
    if (Object.hasOwn(builtins, id)) return { is: 'refused', why: 'Built-in kinds are fixed.' };
    const now = state.kinds.get(id) ?? null;
    if (!isDeepStrictEqual(now, saw)) return { is: 'changed_since', now };
    if (!wants) {
      if (used(sql, state.ties, id)) return { is: 'refused', why: 'A tie still uses this kind.' };
      state.kinds.delete(id);
    } else {
      if (
        'kind' in wants ||
        !wants.forward ||
        !wants.reverse ||
        typeof wants.carries_messages !== 'boolean'
      )
        return { is: 'refused', why: 'Give both labels and the message setting.' };
      state.kinds.set(id, wants);
    }
    return;
  }
  if (wants && (!('kind' in wants) || !valid(wants) || !state.kinds.has(wants.kind)))
    return { is: 'refused', why: 'Give both pages, a known kind and valid dates.' };
  if (
    way_back?.is === 'restore' &&
    (value.kind === 'works_at' || (saw && 'kind' in saw && saw.kind === 'works_at'))
  )
    return { is: 'stays', why: 'Restore keeps companies.' };
  if (!state.ties.has(id)) {
    const row = sql.get<Row>('SELECT * FROM people_ties WHERE id=?', [id]);
    state.ties.set(id, row ? tie(row) : null);
  }
  const now = state.ties.get(id)!;
  if (!isDeepStrictEqual(now, saw)) return { is: 'changed_since', now };
  state.ties.set(id, wants);
}

function save(tx: TransactionSql, change: Change<Value>): Line<Value> {
  const { saw, wants, together, number, way_back } = change;
  if (!wants && saw) {
    if ('kind' in saw) tx.run('DELETE FROM people_ties WHERE id=?', [saw.id]);
    else tx.run('DELETE FROM people_tie_kinds WHERE id=?', [saw.id]);
  } else if (!wants) throw new Error('Empty change');
  else if (!('kind' in wants))
    tx.run(
      `INSERT INTO people_tie_kinds(id,forward,reverse,carries_messages) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET forward=excluded.forward,reverse=excluded.reverse,carries_messages=excluded.carries_messages`,
      [wants.id, wants.forward, wants.reverse, Number(wants.carries_messages)],
    );
  else
    tx.run(
      `INSERT INTO people_ties(id,from_page,to_page,kind_id,start_day,end_day,note)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET from_page=excluded.from_page,
    to_page=excluded.to_page,kind_id=excluded.kind_id,start_day=excluded.start_day,
    end_day=excluded.end_day,note=excluded.note`,
      [
        wants.id,
        wants.from,
        wants.to,
        wants.kind,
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

function review(sql: ReadSql, changes: readonly Change<Value>[]) {
  const groups = Map.groupBy(changes, (c) => c.together ?? c.number);
  const stopped = new Map<number, Stopped<Value>>();
  const accepted: Change<Value>[] = [];
  let state: State = { kinds: definitions(sql), ties: new Map() };
  for (const group of groups.values()) {
    const candidate =
      group.length === 1 ? state : { kinds: new Map(state.kinds), ties: new Map(state.ties) };
    for (const change of group) {
      const result = check_one(sql, change, candidate);
      if (result) stopped.set(change.number, result);
    }
    if (group.some((c) => stopped.has(c.number))) {
      for (const { number } of group)
        if (!stopped.has(number))
          stopped.set(number, { is: 'refused', why: 'Another change in this group stopped.' });
    } else {
      state = candidate;
      accepted.push(...group);
    }
  }
  return { stopped, accepted };
}

export function tie_writer(db: ReadAccess): Writer<Value> {
  return {
    outside: { no: 'Ties stay in People.' },
    async check(_by, changes) {
      const { stopped } = db.read((sql) => review(sql, changes));
      return changes.map((c) => stopped.get(c.number) ?? { is: 'clear' as const });
    },
    write(tx, _act, changes) {
      const { stopped, accepted } = review(tx, changes);
      const lines = accepted.map((change) => save(tx, change));
      const things = new Map<string, { kind: string; id: string }>();
      for (const line of lines)
        for (const { kind, id } of line.about) things.set(kind + ':' + id, { kind, id });
      return { stopped, lines, things: [...things.values()] };
    },
  };
}
