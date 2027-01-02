import type { ReadAccess, TransactionSql } from '../core/database/contracts.ts';
import type { PageThings } from '../shared/page_blocks/index.ts';
import { HOME_CLIENT } from '../shared/page_steps/index.ts';
import type { Act, Author, Change, Line, Stopped, Writer } from '../things/index.ts';
import { ready_change, steps_for_ids } from './changes.ts';
import type { PageWordsData } from './contracts.ts';
import { add_save } from './saves.ts';

class GroupStopped extends Error {
  readonly stopped: Stopped<PageWordsData>;
  readonly change: number;
  constructor(change: number, stopped: Stopped<PageWordsData>) {
    super('One change of this group did not go in');
    this.change = change;
    this.stopped = stopped;
  }
}

/** `things` gives the names and addresses that this author saw in the Markdown. */
export function page_words_writer(parts: {
  readonly database: Pick<ReadAccess, 'read'>;
  readonly now: () => number;
  readonly things: (author: Author) => PageThings;
}): Writer<PageWordsData> {
  const save = (
    tx: TransactionSql,
    act: Act,
    change: Change<PageWordsData>,
  ): Line<PageWordsData> | null => {
    const ready = ready_change(tx, change, () => parts.things(act.by.who));
    if (ready.is !== 'ready') throw new GroupStopped(change.number, ready);
    if (ready.steps.length === 0) return null;
    const saved_by = {
      act_id: act.id,
      change_number: change.number,
      by: act.by,
      saved_at: parts.now(),
    };
    let after = add_save(tx, ready.before, ready, saved_by);
    const ids = steps_for_ids(after.doc);
    if (ids.steps.length > 0)
      after = add_save(tx, after, { client: HOME_CLIENT, ...ids }, saved_by);
    return {
      change: change.number,
      what: 'changed',
      about: [{ kind: 'page', id: after.page, field: 'words' }],
      before: { place: ready.before.place },
      after: { place: after.place },
      ...(change.together === undefined ? {} : { together: change.together }),
    };
  };
  return {
    async check(by, changes) {
      return parts.database.read((sql) =>
        changes.map((change) => {
          const ready = ready_change(sql, change, () => parts.things(by.who));
          return ready.is === 'ready' ? { is: 'clear' } : ready;
        }),
      );
    },
    write(tx, act, changes) {
      const stopped = new Map<number, Stopped<PageWordsData>>();
      const lines: Line<PageWordsData>[] = [];
      const groups = new Map<string | number, Change<PageWordsData>[]>();
      for (const change of changes) {
        const group = change.together ?? change.number;
        groups.set(group, [...(groups.get(group) ?? []), change]);
      }
      for (const group of groups.values())
        try {
          lines.push(
            ...tx.savepoint((inner) => group.flatMap((change) => save(inner, act, change) ?? [])),
          );
        } catch (error) {
          if (!(error instanceof GroupStopped)) throw error;
          for (const { number } of group)
            stopped.set(
              number,
              number === error.change
                ? error.stopped
                : { is: 'refused', why: 'Another change that belongs to this one did not go in.' },
            );
        }
      const pages = new Set(lines.flatMap(({ about }) => about.map(({ id }) => id)));
      return { stopped, lines, things: [...pages].map((id) => ({ kind: 'page', id })) };
    },
    outside: { no: 'The words of a page stay at home.' },
  };
}
