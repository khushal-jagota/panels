/** The home of a moved Manager or of The Boss, from the move until the new machine has it. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { HomeList } from '../executor/wire.generated.ts';
import { read_machine } from '../machines/data.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { manager_agent_key, read_manager } from '../managers/data.ts';
import { CHIEF_SETTINGS_KEY, read_chief_settings } from '../worker_settings/service.ts';

export interface AwaitedHome {
  readonly move_id: string;
  readonly list: HomeList;
  /** What the server knows about the move, for the first message on the new machine. */
  readonly note: string;
}
export const CHIEF_HOME = 'chief';
export function home_agent_key(owner_id: string): string {
  return owner_id === CHIEF_HOME ? CHIEF_SETTINGS_KEY : manager_agent_key(owner_id);
}
export function read_awaited_home(sql: ReadSql, owner_id: string): AwaitedHome | null {
  const saved = sql.get<{ awaited_home_json: string | null }>(
    'SELECT awaited_home_json FROM agents WHERE agent_key=?',
    [home_agent_key(owner_id)],
  )?.awaited_home_json;
  return saved == null ? null : (JSON.parse(saved) as AwaitedHome);
}
export function write_awaited_home(
  tx: TransactionSql,
  owner_id: string,
  home: AwaitedHome | null,
): void {
  tx.run('UPDATE agents SET awaited_home_json=? WHERE agent_key=?', [
    home === null ? null : JSON.stringify(home),
    home_agent_key(owner_id),
  ]);
}
export function owners_with_awaited_home(sql: ReadSql): string[] {
  return sql
    .all<{ agent_key: string }>(
      'SELECT agent_key FROM agents WHERE awaited_home_json IS NOT NULL ORDER BY agent_key',
    )
    .map(({ agent_key }) =>
      agent_key === CHIEF_SETTINGS_KEY ? CHIEF_HOME : agent_key.slice(manager_agent_key('').length),
    );
}
/** The files of these homes are only at this server, or go there now. A server move would lose them. */
export function homes_that_move(sql: ReadSql, collected: readonly string[]): string | null {
  const name = (owner_id: string) => {
    const [title, machine_id] =
      owner_id === CHIEF_HOME
        ? [read_chief_settings(sql).label, agent_machine_id(sql, { kind: 'chief' })]
        : [
            read_manager(sql, owner_id).item.title,
            agent_machine_id(sql, { kind: 'manager', id: owner_id }),
          ];
    return `"${title}" on ${read_machine(sql, machine_id).name}`;
  };
  const waiting = owners_with_awaited_home(sql);
  const now = collected.filter((owner_id) => !waiting.includes(owner_id));
  const words = [
    ...(waiting.length
      ? [
          `The homes of these agents have not arrived: ${waiting.map(name).join(', ')}. Send each a message to start it there, then move the server.`,
        ]
      : []),
    ...(now.length
      ? [`These agents move now: ${now.map(name).join(', ')}. Move the server after that.`]
      : []),
  ];
  return words.length ? words.join(' ') : null;
}
/** What each start must bring first, until the machine has the home. */
export function awaited_home_request(
  sql: ReadSql,
  owner_id: string,
): { home_list?: HomeList; move_id?: string; move_note?: string } {
  const home = read_awaited_home(sql, owner_id);
  return home === null ? {} : { home_list: home.list, move_id: home.move_id, move_note: home.note };
}
