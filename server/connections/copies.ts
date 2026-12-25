/** The copies of the connections on the machines: who has one, and what an agent did with it. */
import { text_message_content } from '../conversation/message_content.ts';
import { PromptDeliveryMode } from '../conversation/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { CopiedLogin } from '../machines/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import type { Accounts } from './accounts/index.ts';
import type { DoneAlone, Replica } from './replica/contracts.ts';
import { make_replica, replica_hash } from './replica/home.ts';
import { COPY_LIVES_MILLISECONDS } from './replica/saved.ts';
import type { ReplicaSource } from './replica/home.ts';

const RENEW_EARLY_MILLISECONDS = 5 * 60_000;

export interface CopiesRuntime extends ReplicaSource {
  readonly accounts: Pick<Accounts, 'renew_early' | 'list'>;
  readonly core: Pick<ConversationSystem, 'send'>;
  now(): number;
}
export class ConnectionCopies {
  private readonly runtime: CopiesRuntime;
  private timer: NodeJS.Timeout | null = null;
  private renewing: Promise<void> | null = null;
  constructor(runtime: CopiesRuntime) {
    this.runtime = runtime;
  }
  /** Goes out with each accepted lease, so a fault here must not refuse the lease. */
  hash(machine_id: string): string | null {
    try {
      const replica = make_replica(this.runtime, machine_id);
      return replica && replica_hash(replica);
    } catch (error) {
      console.warn('the copy of the connections was not made', String(error));
      return null;
    }
  }
  take(machine_id: string): Replica {
    const replica = make_replica(this.runtime, machine_id);
    if (!replica) throw new PlannerError('retry_later', 'The logins are not on this computer.');
    const { database, now } = this.runtime;
    database.write((tx) => {
      forget_copies(tx, machine_id);
      for (const { account_id, service_name, name, login, program_login } of replica.accounts)
        if (login || program_login)
          tx.run(
            'INSERT INTO connection_copies(machine_id,account_id,service_name,account_name,sent_at) VALUES(?,?,?,?,?)',
            [machine_id, account_id, service_name, name, now()],
          );
    });
    return replica;
  }
  /** Only the log of the home shows it, without the input and the result. */
  log_done(machine_id: string, done: readonly DoneAlone[]): void {
    for (const { at, conversation_id, account_id, tool } of done)
      console.info(
        'Connection used while the home was away:',
        JSON.stringify({
          at: new Date(at).toISOString(),
          machine_id,
          conversation_id,
          account_id,
          tool: tool ?? 'request',
        }),
      );
  }
  /** `wait_id` names one wait, so a second delivery of it tells the agent nothing. */
  async tell_home_is_back(
    ctx: RequestContext,
    wait_id: string,
    account: string | null,
  ): Promise<void> {
    if (ctx.conversationId === null)
      throw new PlannerError('agent_forbidden', 'Only an agent waits for the home.');
    // The User can disconnect the account while the agent waits, and the agent must still wake.
    const what =
      this.runtime.accounts.list().find(({ account_id }) => account_id === account)?.service_name ??
      'a service';
    await this.runtime.core.send(
      ctx.conversationId,
      text_message_content(
        `The home of Regular Staff is back. Do again what waited for it with ${what}. Nothing of it was done before.`,
      ),
      {
        sender_label: 'Regular Staff connection result',
        sender_message_id: `connection-wait:${wait_id}`,
        mode: PromptDeliveryMode.steer,
        record_refusal: true,
      },
    );
  }
  /** Keeps at least half of the time of each login that another computer has a copy of. */
  start(): void {
    this.timer = setInterval(() => {
      const { accounts, database } = this.runtime;
      const elsewhere = database.read((sql) =>
        sql.all<{ account_id: string }>(
          'SELECT DISTINCT account_id FROM connection_copies JOIN machines USING(machine_id) WHERE machine_id<>? AND removed_at_ms IS NULL',
          [home_machine_id(sql)],
        ),
      );
      this.renewing ??= accounts
        .renew_early(new Set(elsewhere.map(({ account_id }) => account_id)))
        .catch((error: unknown) => console.warn('early renewal failed', String(error)))
        .finally(() => (this.renewing = null));
    }, RENEW_EARLY_MILLISECONDS);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
/** For a machine that deleted its copy, or that is gone with its disk. */
export function forget_copies(tx: TransactionSql, machine_id: string): void {
  tx.run('DELETE FROM connection_copies WHERE machine_id=?', [machine_id]);
}
/** The accounts whose login is still on this machine. */
export const copies_of = (sql: ReadSql, machine_id: string): CopiedLogin[] =>
  sql.all(
    'SELECT service_name,account_name FROM connection_copies WHERE machine_id=? ORDER BY service_name,account_name',
    [machine_id],
  );
/** How long a machine that is away works with its copy. Null when it has none. */
export function works_alone(
  sql: ReadSql,
  machine_id: string,
  last_contact_at_ms: number | null,
  now: number,
): { since_ms: number; until_ms: number } | null {
  if (last_contact_at_ms === null || !copies_of(sql, machine_id).length) return null;
  const until_ms = last_contact_at_ms + COPY_LIVES_MILLISECONDS;
  return until_ms > now ? { since_ms: last_contact_at_ms, until_ms } : null;
}
