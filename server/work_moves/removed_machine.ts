/** Work that leaves a removed machine. No process there can prove a stop or a push. */
import { execFile } from 'node:child_process';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { revoke_agents } from '../executor/data/agent_revocation.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { read_machine } from '../machines/data.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { read_work, unfinished_work, write_work_destination } from './data.ts';
import { CHIEF_HOME, read_awaited_home } from './homes_data.ts';
import type { WorkMoveOwner, WorkMoveProof } from './contracts.ts';

const ORIGIN_LIMIT_MS = 20_000;
type TicketBranch = { ticket_id: string; repository_url: string; branch: string };

/** Open Tickets, every Manager that was not deleted, also an archived one, and The Boss. */
export function work_on_machine(sql: ReadSql, machine_id: string): WorkMoveOwner[] {
  const managers = sql
    .all<{ id: string }>('SELECT id FROM managers ORDER BY id')
    .map(({ id }) => ({ kind: 'manager' as const, id }));
  return [...unfinished_work(sql).filter(({ kind }) => kind !== 'manager'), ...managers].filter(
    (owner) =>
      (owner.kind === 'ticket'
        ? sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [owner.id])
            ?.machine_id
        : agent_machine_id(sql, owner)) === machine_id,
  );
}
/** The branch of the last checkout, whose name comes from the checkout that the home registered. */
function last_branch(sql: ReadSql, ticket_id: string): TicketBranch | null {
  const { repository_url, published_branch } = read_ticket_workspace_repository(sql, ticket_id);
  if (repository_url === null) return null;
  const workspace = sql.get<{ workspace_id: string }>(
    'SELECT w.workspace_id FROM ticket_workspace_conversations w JOIN conversations c USING(conversation_id) WHERE w.ticket_id=? ORDER BY c.created_at DESC,c.rowid DESC LIMIT 1',
    [ticket_id],
  );
  const branch =
    published_branch ??
    (workspace ? `ticket/${ticket_id}-workspace-${workspace.workspace_id.slice(0, 12)}` : null);
  return branch === null ? null : { ticket_id, repository_url, branch };
}
function origin_heads(repository_url: string, branches: readonly string[]) {
  return new Promise<ReadonlyMap<string, string>>((resolve) => {
    execFile(
      'git',
      ['ls-remote', '--', repository_url, ...branches.map((branch) => `refs/heads/${branch}`)],
      { timeout: ORIGIN_LIMIT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout) => {
        if (error) console.warn('Cannot read the pushed branches of a lost machine', error.message);
        const heads = new Map<string, string>();
        for (const line of error ? [] : stdout.trim().split('\n')) {
          const [commit, ref] = line.split('\t');
          if (commit && ref) heads.set(ref.slice('refs/heads/'.length), commit);
        }
        resolve(heads);
      },
    );
  });
}
/** What these Tickets pushed, as origin has it now. It takes the place of the machine's proof. */
export async function pushed_branches(
  database: Database,
  owners: readonly WorkMoveOwner[],
): Promise<{ branches: ReadonlyMap<string, WorkMoveProof> }> {
  const known = database.read((sql) =>
    owners.flatMap((owner) => {
      const branch = owner.kind === 'ticket' ? last_branch(sql, owner.id) : null;
      return branch === null ? [] : [branch];
    }),
  );
  const branches = new Map<string, WorkMoveProof>();
  await Promise.all(
    [...Map.groupBy(known, ({ repository_url }) => repository_url)].map(async ([url, tickets]) => {
      const heads = await origin_heads(
        url,
        tickets.map(({ branch }) => branch),
      );
      for (const { ticket_id, branch } of tickets) {
        const published_revision = heads.get(branch);
        if (published_revision !== undefined)
          branches.set(ticket_id, { published_branch: branch, published_revision });
      }
    }),
  );
  return { branches };
}
/** The new machine and the end of the old rights, in the caller's one write. */
export function leave_removed_machine(
  tx: TransactionSql,
  owner: WorkMoveOwner,
  machine_id: string,
  branches: ReadonlyMap<string, WorkMoveProof>,
  now: number,
): void {
  const target: Principal = owner.kind === 'chief' ? { kind: 'chief', id: 'chief' } : owner;
  const work = read_work(tx, owner);
  const from = read_machine(tx, work.machine_id).name;
  const proof = (owner.kind === 'ticket' ? branches.get(owner.id) : undefined) ?? {
    published_branch: null,
    published_revision: null,
  };
  const start =
    proof.published_branch === null
      ? 'The server found no pushed branch of it. Look on origin for branches of this Ticket before you start again.'
      : `The checkout starts from branch ${proof.published_branch} at commit ${proof.published_revision}, as origin has it now.`;
  if (owner.kind !== 'chief')
    revoke_agents(tx, { ...owner, conversation_id: work.conversation_id }, now);
  write_work_destination(
    tx,
    owner,
    work,
    machine_id,
    proof,
    now,
    `${from}, the old machine, is gone. Work of this Ticket that was not pushed is lost. ${start}`,
    // A home that never reached the lost machine is still complete at the server.
    owner.kind === 'ticket'
      ? null
      : read_awaited_home(tx, owner.kind === 'chief' ? CHIEF_HOME : owner.id),
  );
  // A stop that the lost machine never proved must not hold the messages back.
  finish_recipient_lifecycle(tx, target, begin_recipient_lifecycle(tx, target));
}
