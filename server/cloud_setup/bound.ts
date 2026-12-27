/** The cloud setup of a home, for the parts that have only its database. */
import type { RequestContext } from '../core/contracts.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import type { CloudSetup, NewTicket } from './index.ts';

const homes = new WeakMap<Database, CloudSetup>();

export function bind_cloud_setup(database: Database, setup: CloudSetup): void {
  homes.set(database, setup);
}
/** What the chat of the agent that made this Ticket shows in the same write. Mostly nothing. */
export function ask_for_cloud_setup(
  database: Database,
  tx: TransactionSql,
  ctx: RequestContext,
  created: Record<string, unknown>,
): ConversationEventPayload[] {
  return homes.get(database)?.ask(tx, ctx, created as unknown as NewTicket) ?? [];
}
