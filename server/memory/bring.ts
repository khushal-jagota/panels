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
      const caller =
        talk && context.database.read((sql) => canonical_principal(sql, talk.conversation_id));
      return talk && caller && { caller, talk };
    })) ?? null;
}
