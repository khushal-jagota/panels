import { canonical_principal } from '../agent_identity/data.ts';
import type { Database } from '../core/database/contracts.ts';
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
        return { caller, talk: { ...talk, project_id: project_id ?? null } };
      });
    })) ?? null;
}
