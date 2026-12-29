import { canonical_principal } from '../agent_identity/data.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { BroughtPages, Talk } from './contracts.ts';
import type { Memory } from './memory.ts';

/** What each conversation asks when a message goes to its agent. */
export function bring_memories(context: {
  readonly database: Database;
  memory(): Memory | undefined;
}): (read_talk: () => Talk | null) => Promise<BroughtPages | null> {
  return async (read_talk) =>
    (await context.memory()?.front.bring(() => {
      const talk = read_talk();
      if (!talk) return null;
      return context.database.read((sql) => {
        const caller = canonical_principal(sql, talk.conversation_id);
        if (!caller) return null;
        const table =
          caller.kind === 'ticket' ? 'tickets' : caller.kind === 'manager' ? 'managers' : null;
        const project_id = table
          ? sql.get<{ project_id: string | null }>(
              'SELECT project_id FROM ' + table + ' WHERE id=?',
              [caller.id],
            )?.project_id
          : null;
        return {
          caller,
          talk: { ...talk, project_id: project_id ?? null },
          still_has: says_when_it_forgets(sql, talk) ? talk.brought : talk.brought_today,
        };
      });
    })) ?? null;
}
const says_when_it_forgets = (sql: ReadSql, { conversation_id }: Talk): boolean => {
  const { backend_key } = sql.get<{ backend_key: string }>(
    'SELECT backend_key FROM conversations WHERE conversation_id=?',
    [conversation_id],
  )!;
  return built_in_driver_of(backend_key)?.manifest.reports_compaction === true;
};
