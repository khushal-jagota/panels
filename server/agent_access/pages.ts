/** A page has the access of the agent that wrote it. This is the one place that says which. */
import { ASKING_MANAGER_ENV } from '../agent_identity/subagents.ts';
import { posix } from 'node:path';
import { address_names, file_address } from '../files/cli/links.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { current_manager_id, previous_manager_id } from '../managers/id_replacements.ts';
import type { PageWriter, Writers } from './contracts.ts';
import { acts_without_a_yes } from './index.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';

/** A name of a file, with the agent whose folder holds it. */
export interface NamedPlace {
  readonly writer: PageWriter;
  /** Below the folder of the writer. */
  readonly path: string;
}
const DATA = '/data/files/';
const folder_of = ({ kind, id }: PageWriter) => (kind === 'chief' ? kind : `${kind}s/${id}`);

/**
 * Where the file stands that `holder` names: an address, a path on a disk or a name in its own
 * folder. Null is a place that nobody knows. The command line finds the file with the same function.
 */
export function place_of(name: string, holder: PageWriter): NamedPlace | null {
  let given = name.trim();
  if (!/^(?:[a-z][a-z0-9+.-]*:|[/#])/i.test(given)) {
    const path = posix.normalize(given);
    // A name that stays in its first folder is a file of the holder.
    if (path.split('/')[0] === given.split('/')[0] && path !== '..' && !path.startsWith('../'))
      return { writer: holder, path };
    given = posix.normalize(`${DATA}${folder_of(holder)}/${given}`);
    // The search for a file starts in more than one folder, so such a name can mean another one.
    if (given.startsWith(`${DATA}${folder_of(holder)}/`)) return null;
  } else if (/^\/(?!files\/)/.test(given)) given = posix.normalize(given);
  const address = file_address(given);
  if (address === null) return null;
  const [kind, ...names] = address_names(address);
  if (kind === 'chief') return { writer: { kind, id: '' }, path: names.join('/') };
  // Any agent can have the file of a service.
  if (kind !== 'tickets' && kind !== 'managers') return null;
  const [id, ...path] = names;
  return {
    writer: { kind: kind === 'tickets' ? 'ticket' : 'manager', id: id! },
    path: path.join('/'),
  };
}

/** The programs that ask first, of all programs that ever worked on this home. */
const programs_that_ask = (sql: ReadSql): string[] =>
  sql
    .all<{ program: string }>('SELECT DISTINCT backend_key AS program FROM conversations')
    .map(({ program }) => program)
    .filter((program) => !acts_without_a_yes(sql, program));

/** Whether a program on this home asks first. It counts for a page whose writer nobody knows. */
export const a_program_asks_first = (sql: ReadSql): boolean => programs_that_ask(sql).length > 0;

/** It changes with each choice and with Dangerous mode, and while a program asks first, when one more
 * agent works. */
export const page_access_version = (sql: ReadSql): string =>
  JSON.stringify([
    sql.all('SELECT program,mode,changed_at FROM agent_access ORDER BY program'),
    read_dangerous_mode(sql),
    a_program_asks_first(sql) &&
      sql.all('SELECT backend_key,count(*) AS agents FROM conversations GROUP BY backend_key'),
  ]);

export const key_of = ({ kind, id }: PageWriter) => (kind === 'chief' ? kind : `${kind} ${id}`);

/** For whom a conversation was made. It also names a reviewer's Ticket. */
function keys_of(identity: string): string[] {
  const named = new Map(JSON.parse(identity) as [string, string][]);
  const [actor, ticket, manager, asking_manager] = [
    'PLAN_ACTOR',
    'PLAN_TICKET_ID',
    'PLAN_MANAGER_ID',
    ASKING_MANAGER_ENV,
  ].map((name) => named.get(name));
  const of_chief = actor === 'subagent' && !ticket && !asking_manager;
  return [
    ...(ticket ? [key_of({ kind: 'ticket', id: ticket })] : []),
    ...(actor === 'chief' || of_chief ? [key_of({ kind: 'chief', id: '' })] : []),
    ...(actor === 'manager' && manager ? [key_of({ kind: 'manager', id: manager })] : []),
    ...(asking_manager ? [key_of({ kind: 'manager', id: asking_manager })] : []),
  ];
}

/** Whether this home has the agent. */
const is_known = (sql: ReadSql, { kind, id }: PageWriter): boolean =>
  kind === 'chief' ||
  (kind === 'ticket'
    ? sql.get('SELECT 1 FROM tickets WHERE id=?', [id])
    : sql.get('SELECT 1 FROM managers WHERE id=?', [current_manager_id(sql, id)])) !== undefined;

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
  asks_first(sql: ReadSql, writers_of: () => Writers): boolean {
    const programs = programs_that_ask(sql);
    if (!programs.length) return false;
    const wanted = new Set<string>();
    for (const writer of writers_of()) {
      if (writer === null || !is_known(sql, writer)) return true;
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
