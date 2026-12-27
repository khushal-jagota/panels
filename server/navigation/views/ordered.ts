import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Membership, Position, WindowPosition } from './contracts.ts';
import { compact } from '../logic/json.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { comparePositions } from './ordering.ts';
export type OrderedGroup = readonly [section: string, profile: string, locale: string];
interface OrderedMember extends Membership {
  position: number;
}
function tuple(row: Membership): Position {
  return [row.rank, row.title_key, row.id_key, row.kind, row.id];
}
/** The members of one group that this commit changed. A new row is null for a member that left. */
export type GroupChanges = Map<string, { kind: string; id: string; row: Membership | null }>;
const MOST_SINGLE_MOVES = 16;
/** The saved order is the full sort of the old members. It must become the full sort of the new ones. */
export function reorderGroup(tx: TransactionSql, group: OrderedGroup, changes: GroupChanges): void {
  if (changes.size > MOST_SINGLE_MOVES) return rewriteGroup(tx, group);
  for (const { kind, id, row } of changes.values()) moveMember(tx, group, kind, id, row);
}
function moveMember(
  tx: TransactionSql,
  group: OrderedGroup,
  kind: string,
  id: string,
  row: Membership | null,
): void {
  const where = 'section_key=? AND profile=? AND locale=?';
  const total =
    (tx.get<{ last: number | null }>(
      `SELECT MAX(position) AS last FROM navigation_view_ordered WHERE ${where}`,
      [...group],
    )?.last ?? -1) + 1;
  const old = tx.get<{ position: number }>(
    `DELETE FROM navigation_view_ordered WHERE ${where} AND kind=? AND id=? RETURNING position`,
    [...group, kind, id],
  )?.position;
  const from = old ?? total;
  const kept = old === undefined ? total : total - 1;
  let to = kept;
  if (row) {
    const { row: at } = orderedRows(tx, group, total);
    let low = 0;
    while (low < to) {
      const middle = Math.floor((low + to) / 2);
      // The removed row left a gap at `from`, which the search steps over.
      const position = at(middle < from ? middle : middle + 1);
      if (comparePositions(group[2], position, tuple(row)) < 0) low = middle + 1;
      else to = middle;
    }
  }
  if (from !== to) {
    const step = from < to ? -1 : 1;
    // Positions are unique, so the rows between pass through negative numbers.
    tx.run(
      `UPDATE navigation_view_ordered SET position=-1-(position+?) WHERE ${where} AND position BETWEEN ? AND ?`,
      [step, ...group, Math.min(from + 1, to), Math.max(from - 1, to)],
    );
    tx.run(
      `UPDATE navigation_view_ordered SET position=-1-position WHERE ${where} AND position<0`,
      [...group],
    );
  }
  if (row)
    tx.run('INSERT INTO navigation_view_ordered VALUES(?,?,?,?,?,?,?,?,?)', [
      ...group,
      to,
      row.kind,
      row.id,
      row.rank,
      row.title_key,
      row.id_key,
    ]);
}
function rewriteGroup(tx: TransactionSql, group: OrderedGroup): void {
  const rows = tx.all<Membership>(
    'SELECT * FROM navigation_view_memberships WHERE section_key=? AND profile=? AND locale=?',
    [...group],
  );
  // This sorts the whole group again inside the write transaction. It took 313 ms at 10,000
  // members, so only a change of many members comes here.
  rows.sort((left, right) => comparePositions(group[2], tuple(left), tuple(right)));
  tx.run('DELETE FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=?', [
    ...group,
  ]);
  for (let position = 0; position < rows.length; position++) {
    const row = rows[position];
    tx.run('INSERT INTO navigation_view_ordered VALUES(?,?,?,?,?,?,?,?,?)', [
      ...group,
      position,
      row.kind,
      row.id,
      row.rank,
      row.title_key,
      row.id_key,
    ]);
  }
}
export interface OrderedRows {
  row(index: number): WindowPosition;
  seek(boundary: WindowPosition, after: boolean): number;
  index(row: WindowPosition): number;
}
export function orderedRows(sql: ReadSql, group: OrderedGroup, total: number): OrderedRows {
  const cache = new Map<number, WindowPosition>();
  const indexes = new Map<string, number>();
  function row(index: number): WindowPosition {
    const old = cache.get(index);
    if (old) return old;
    const member = sql.get<OrderedMember>(
      'SELECT kind,id,rank,title_key,id_key FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? AND position=?',
      [...group, index],
    );
    if (!member) throw new NavigationUnavailable('navigation ordered projection is incomplete');
    const position: WindowPosition = tuple(member);
    cache.set(index, position);
    indexes.set(compact([member.kind, member.id]), index);
    return position;
  }
  return {
    row,
    seek(boundary, after) {
      let low = 0,
        high = total;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const comparison = comparePositions(group[2], row(middle), boundary);
        if (comparison < 0 || (after && comparison === 0)) low = middle + 1;
        else high = middle;
      }
      return low;
    },
    index(position) {
      const index = indexes.get(compact(position.slice(-2)));
      if (index === undefined) throw new Error('navigation continuation was not admitted');
      return index;
    },
  };
}
