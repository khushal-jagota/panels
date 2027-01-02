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
// Each move can shift half of the list twice, so from about five moves one full rewrite is faster.
const MOST_SINGLE_MOVES = 3;
const FAR = 2 ** 40;
/** The saved order is the full sort of the old members. It must become the full sort of the new ones. */
export function reorderGroup(tx: TransactionSql, group: OrderedGroup, changes: GroupChanges): void {
  if (changes.size > MOST_SINGLE_MOVES) return rewriteGroup(tx, group);
  for (const { kind, id, row } of changes.values()) moveMember(tx, group, kind, id, row);
}
/**
 * Positions have no gaps, but the first one can be any number. So a member that joins or leaves
 * near one end moves only the rows on that side, and a newly done Ticket goes first at no cost.
 */
function moveMember(
  tx: TransactionSql,
  group: OrderedGroup,
  kind: string,
  id: string,
  row: Membership | null,
): void {
  const where = 'section_key=? AND profile=? AND locale=?';
  const { first, last } = positionRange(tx, group);
  const old = tx.get<{ position: number }>(
    `SELECT position FROM navigation_view_ordered WHERE ${where} AND kind=? AND id=?`,
    [...group, kind, id],
  )?.position;
  if (old === undefined && !row) return;
  const total = last - first + 1;
  const kept = old === undefined ? total : total - 1;
  // The place that gets free, and the place that must be free after the rows between moved by one.
  let free = old ?? first - 1;
  let hole = last;
  if (row) {
    const { row: at } = orderedRows(tx, group, total);
    let low = 0;
    let high = kept;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      // The search steps over the old place of this member.
      const position = at(old === undefined || first + middle < old ? middle : middle + 1);
      if (comparePositions(group[2], position, tuple(row)) < 0) low = middle + 1;
      else high = middle;
    }
    hole = first + low;
    if (old === undefined) {
      if (low * 2 < kept) hole -= 1;
      else free = last + 1;
    }
  } else if (free - first < last - free) hole = first;
  const shift = (from: number, to: number, step: -1 | 1): void => {
    if (from > to) return;
    // Positions are unique, so the rows between pass through numbers that no list reaches.
    tx.run(
      `UPDATE navigation_view_ordered SET position=position+? WHERE ${where} AND position BETWEEN ? AND ?`,
      [FAR + step, ...group, from, to],
    );
    tx.run(`UPDATE navigation_view_ordered SET position=position-? WHERE ${where} AND position>?`, [
      FAR,
      ...group,
      FAR / 2,
    ]);
  };
  let insertAt = hole;
  if (old !== undefined)
    tx.run(`DELETE FROM navigation_view_ordered WHERE ${where} AND position=?`, [...group, old]);
  if (old !== undefined && row) {
    const low = hole - first;
    const directCost = Math.abs(hole - old);
    const closeLeft = old - first <= last - old;
    const closeCost = closeLeft ? old - first : last - old;
    const openLeft = low <= kept - low;
    const openCost = openLeft ? low : kept - low;
    if (closeCost + openCost < directCost) {
      if (closeLeft) shift(first, old - 1, 1);
      else shift(old + 1, last, -1);
      const newFirst = closeLeft ? first + 1 : first;
      const newLast = closeLeft ? last : last - 1;
      if (openLeft) {
        shift(newFirst, newFirst + low - 1, -1);
        insertAt = newFirst + low - 1;
      } else {
        shift(newFirst + low, newLast, 1);
        insertAt = newFirst + low;
      }
    } else if (free !== hole) {
      shift(Math.min(free + 1, hole), Math.max(free - 1, hole), free < hole ? -1 : 1);
    }
  } else if (free !== hole) {
    shift(Math.min(free + 1, hole), Math.max(free - 1, hole), free < hole ? -1 : 1);
  }
  if (row)
    tx.run('INSERT INTO navigation_view_ordered VALUES(?,?,?,?,?,?,?,?,?)', [
      ...group,
      insertAt,
      row.kind,
      row.id,
      row.rank,
      row.title_key,
      row.id_key,
    ]);
}
function positionRange(sql: ReadSql, group: OrderedGroup): { first: number; last: number } {
  const end = (direction: 'ASC' | 'DESC') =>
    sql.get<{ position: number }>(
      `SELECT position FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? ORDER BY position ${direction} LIMIT 1`,
      [...group],
    )?.position;
  return { first: end('ASC') ?? 0, last: end('DESC') ?? -1 };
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
  /** Reads these rows in one query, so that `row` finds them. */
  load(start: number, count: number): void;
  row(index: number): WindowPosition;
  seek(boundary: WindowPosition, after: boolean): number;
  index(row: WindowPosition): number;
}
export function orderedRows(sql: ReadSql, group: OrderedGroup, total: number): OrderedRows {
  const { first } = positionRange(sql, group);
  const cache = new Map<number, WindowPosition>();
  const indexes = new Map<string, number>();
  function keep(index: number, member: OrderedMember): WindowPosition {
    const position: WindowPosition = tuple(member);
    cache.set(index, position);
    indexes.set(compact([member.kind, member.id]), index);
    return position;
  }
  function load(start: number, count: number): void {
    const members = sql.all<OrderedMember>(
      'SELECT position,kind,id,rank,title_key,id_key FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? AND position BETWEEN ? AND ?',
      [...group, first + start, first + start + count - 1],
    );
    for (const member of members) keep(member.position - first, member);
  }
  function row(index: number): WindowPosition {
    const old = cache.get(index);
    if (old) return old;
    const member = sql.get<OrderedMember>(
      'SELECT kind,id,rank,title_key,id_key FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? AND position=?',
      [...group, first + index],
    );
    if (!member) throw new NavigationUnavailable('navigation ordered projection is incomplete');
    return keep(index, member);
  }
  return {
    load,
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
