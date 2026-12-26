/** A page has the access of the agent that wrote it. This is the one place that says which. */
import { posix } from 'node:path';
import type { ReadSql } from '../core/database/contracts.ts';
import { current_manager_id, previous_manager_id } from '../managers/id_replacements.ts';
import { has_full_access } from './index.ts';

/** The agent whose folder holds a page. */
export interface PageWriter {
  readonly kind: 'ticket' | 'manager' | 'chief';
  readonly id: string;
}

/** An address of a file, or its path on the disk of the home or of a joined machine. */
const IN_A_FOLDER =
  /^(?:(?:https?:\/\/[^/]+)?\/files|(?:file:\/\/)?\/(?:.*?\/)?(?:data\/files|Panels\/[^/]+\/artifacts))\/(?:(chief)|(tickets|managers|sprint-items)\/([^/?#]+))\//;

/** The agent in whose folder this file stands, or null for another place. */
export function writer_of(file: string): PageWriter | null {
  const found = IN_A_FOLDER.exec(posix.normalize(file));
  if (!found) return null;
  if (found[1]) return { kind: 'chief', id: '' };
  return { kind: found[2] === 'tickets' ? 'ticket' : 'manager', id: found[3]! };
}

/** The programs that ask first, of all programs that ever worked on this home. */
const programs_that_ask = (sql: ReadSql): string[] =>
  sql
    .all<{ program: string }>('SELECT DISTINCT backend_key AS program FROM conversations')
    .map(({ program }) => program)
    .filter((program) => !has_full_access(sql, program));

/** Whether a program on this home asks first. It counts for a page whose writer nobody knows. */
export const a_program_asks_first = (sql: ReadSql): boolean => programs_that_ask(sql).length > 0;

const key_of = ({ kind, id }: PageWriter) => (kind === 'chief' ? kind : `${kind} ${id}`);

/** For whom a conversation was made. It also names a reviewer's Ticket. */
function keys_of(identity: string): string[] {
  const named = new Map(JSON.parse(identity) as [string, string][]);
  const [actor, ticket, manager] = ['PLAN_ACTOR', 'PLAN_TICKET_ID', 'PLAN_MANAGER_ID'].map((name) =>
    named.get(name),
  );
  return [
    ...(ticket ? [key_of({ kind: 'ticket', id: ticket })] : []),
    ...(actor === 'chief' ? [key_of({ kind: 'chief', id: '' })] : []),
    ...(actor === 'manager' && manager ? [key_of({ kind: 'manager', id: manager })] : []),
  ];
}

export class PageAccess {
  /**
   * For whom each conversation was made. That never changes, so each one is read one time: the
   * rows are large, and a page of Review asks for many cards. Its program can change.
   */
  private readonly made_for = new Map<string, readonly string[]>();

  /**
   * Whether a page is closed: a program that worked for one of its writers asks first now. `null` is
   * a writer that nobody knows.
   */
  asks_first(sql: ReadSql, writers: readonly (PageWriter | null)[]): boolean {
    const programs = programs_that_ask(sql);
    if (!programs.length) return false;
    const wanted = new Set<string>();
    for (const writer of writers) {
      if (writer === null) return true;
      wanted.add(key_of(writer));
      if (writer.kind !== 'manager') continue;
      // An old conversation can hold the earlier ID of its Manager.
      const id = current_manager_id(sql, writer.id);
      for (const one of [id, previous_manager_id(sql, id)])
        if (one !== null) wanted.add(key_of({ kind: 'manager', id: one }));
    }
    return sql
      .all<{ id: string }>(
        `SELECT conversation_id AS id FROM conversations
         WHERE backend_key IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(programs)],
      )
      .some(({ id }) => this.keys(sql, id).some((key) => wanted.has(key)));
  }

  private keys(sql: ReadSql, conversation_id: string): readonly string[] {
    let keys = this.made_for.get(conversation_id);
    if (!keys) {
      keys = keys_of(
        sql.get<{ identity: string }>(
          'SELECT identity_environment_variables AS identity FROM conversations WHERE conversation_id=?',
          [conversation_id],
        )!.identity,
      );
      this.made_for.set(conversation_id, keys);
    }
    return keys;
  }
}
