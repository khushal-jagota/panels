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
import { take_waiting_messages } from '../message_delivery/data/moved_messages.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { ORDINARY_MANAGERS, supervisor_id, supervisor_with_id } from '../managers/supervisors.ts';
import { read_work, unfinished_work, write_work_destination } from './data.ts';
import { read_awaited_home } from './homes_data.ts';
import type { WorkMoveOwner, WorkMoveProof } from './contracts.ts';

const ORIGIN_LIMIT_MS = 20_000;

/** Open Tickets, every Manager that was not deleted, also an archived one, and The Boss. */
export function work_on_machine(sql: ReadSql, machine_id: string): WorkMoveOwner[] {
  const managers = sql
    .all<{ id: string }>(`SELECT id FROM ${ORDINARY_MANAGERS} ORDER BY id`)
    .map(({ id }) => ({ kind: 'manager' as const, id }));
  return [...unfinished_work(sql).filter(({ kind }) => kind !== 'manager'), ...managers].filter(
    (owner) =>
      (owner.kind === 'ticket'
        ? sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [owner.id])
            ?.machine_id
        : agent_machine_id(sql, owner)) === machine_id,
  );
}
/** What origin has of one Ticket. `start` is null when nobody can tell which branch is the last. */
export interface PushedWork {
  readonly start: WorkMoveProof | null;
  readonly branches: readonly string[];
}
interface TicketBranches {
  readonly ticket_id: string;
  readonly repository_url: string;
  /** The branch of the last move, then the first name of the last checkout. */
  readonly known: readonly string[];
}
function known_branches(sql: ReadSql, ticket_id: string): TicketBranches | null {
  const { repository_url, published_branch } = read_ticket_workspace_repository(sql, ticket_id);
  if (repository_url === null) return null;
  const workspace = sql.get<{ workspace_id: string }>(
    'SELECT workspace_id FROM ticket_workspace_conversations WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1',
    [ticket_id],
  );
  return {
    ticket_id,
    repository_url,
    known: [
      ...(published_branch ? [published_branch] : []),
      ...(workspace
        ? [`ticket/${ticket_id}-workspace-${workspace.workspace_id.slice(0, 12)}`]
        : []),
    ],
  };
}
function origin_heads(repository_url: string, names: readonly string[]) {
  return new Promise<ReadonlyMap<string, string>>((resolve) => {
    execFile(
      'git',
      ['ls-remote', '--', repository_url, ...names.map((name) => `refs/heads/${name}`)],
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
): Promise<ReadonlyMap<string, PushedWork>> {
  const tickets = database.read((sql) =>
    owners.flatMap((owner) =>
      owner.kind === 'ticket' ? (known_branches(sql, owner.id) ?? []) : [],
    ),
  );
  const pushed = new Map<string, PushedWork>();
  await Promise.all(
    [...Map.groupBy(tickets, ({ repository_url }) => repository_url)].map(async ([url, group]) => {
      const heads = await origin_heads(
        url,
        group.flatMap(({ ticket_id, known }) => [`ticket/${ticket_id}*`, ...known]),
      );
      for (const { ticket_id, known } of group) {
        const branches = [...heads.keys()].filter(
          (name) =>
            known.includes(name) || new RegExp(`^ticket/${ticket_id}(?![0-9a-z])`).test(name),
        );
        const branch =
          known.find((name) => heads.has(name)) ?? (branches.length === 1 ? branches[0]! : null);
        pushed.set(ticket_id, {
          start:
            branch === null
              ? null
              : { published_branch: branch, published_revision: heads.get(branch)! },
          branches,
        });
      }
    }),
  );
  return pushed;
}
/** The new machine and the end of the old rights, in the caller's one write. */
export function leave_removed_machine(
  tx: TransactionSql,
  owner: WorkMoveOwner,
  machine_id: string,
  pushed: ReadonlyMap<string, PushedWork>,
  now: number,
): void {
  const target: Principal =
    owner.kind === 'ticket' ? owner : supervisor_with_id(supervisor_id(owner));
  const work = read_work(tx, owner);
  const from = read_machine(tx, work.machine_id).name;
  const { start = null, branches = [] } =
    (owner.kind === 'ticket' ? pushed.get(owner.id) : undefined) ?? {};
  const words = [
    `${from}, the old machine, is gone. Work of this Ticket that was not pushed is lost.`,
    start === null
      ? 'The checkout starts new.'
      : `The checkout starts from branch ${start.published_branch} at commit ${start.published_revision}, as origin has it now.`,
    ...(branches.length > 1 || (start === null && branches.length)
      ? [
          `Origin has these branches of this Ticket: ${branches.join(', ')}. Check which one has the last work.`,
        ]
      : start === null
        ? [
            'The server found no branch of this Ticket on origin. Look there before you start again.',
          ]
        : []),
  ];
  // Only what a person wrote and the lost machine never fetched. What it fetched stays uncertain.
  if (work.conversation_id !== null)
    take_waiting_messages(tx, work.conversation_id, target, { sent_by: 'owner' });
  if (owner.kind !== 'chief')
    revoke_agents(tx, { ...owner, conversation_id: work.conversation_id }, now);
  write_work_destination(
    tx,
    owner,
    work,
    machine_id,
    start ?? { published_branch: null, published_revision: null },
    now,
    words.join(' '),
    // A home that never reached the lost machine is still complete at the server.
    owner.kind === 'ticket' ? null : read_awaited_home(tx, supervisor_id(owner)),
  );
  // A stop that the lost machine never proved must not hold the messages back.
  finish_recipient_lifecycle(tx, target, begin_recipient_lifecycle(tx, target));
}
