/** Work that leaves a removed machine. No process there can prove a stop or a push. */
import { execFile } from 'node:child_process';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { revoke_agents } from '../executor/data/agent_revocation.ts';
import { branch_heads } from '../github/branches.ts';
import { github_repository } from '../github/logic/repository.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { cloud_computers } from '../cloud/bound.ts';
import { is_unborn_cloud_computer, was_cloud_computer } from '../cloud/data.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { machine_is_removed, read_machine } from '../machines/data.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { take_waiting_messages } from '../message_delivery/data/moved_messages.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { ORDINARY_MANAGERS, supervisor_id, supervisor_with_id } from '../managers/supervisors.ts';
import { move_account, read_work, unfinished_tickets, write_work_destination } from './data.ts';
import { read_awaited_home } from './homes_data.ts';
import type { WorkMoveOwner } from './contracts.ts';

const ORIGIN_LIMIT_MS = 20_000;

/** Open Tickets, every Manager that was not deleted, also an archived one, and The Boss. */
export function work_on_machines(
  sql: ReadSql,
  machine_ids: readonly string[],
): ReadonlyMap<string, readonly WorkMoveOwner[]> {
  const work = new Map<string, WorkMoveOwner[]>(
    machine_ids.map((id) => [id, unfinished_tickets(sql, id)]),
  );
  const managers = sql
    .all<{ id: string }>(`SELECT id FROM ${ORDINARY_MANAGERS} ORDER BY id`)
    .map(({ id }) => ({ kind: 'manager' as const, id }));
  if (work.size > 0)
    for (const owner of [{ kind: 'chief' as const }, ...managers])
      work.get(agent_machine_id(sql, owner))?.push(owner);
  return work;
}
export function work_on_machine(sql: ReadSql, machine_id: string): readonly WorkMoveOwner[] {
  return work_on_machines(sql, [machine_id]).get(machine_id)!;
}
/** What origin has of one Ticket. `start` is null when nobody can tell which branch is the last. */
export interface PushedWork {
  readonly start: { readonly published_branch: string; readonly published_revision: string } | null;
  readonly branches: readonly string[];
  readonly further: readonly (Omit<PushedWork, 'further'> & { readonly name: string })[];
}
interface TicketBranches {
  readonly ticket_id: string;
  /** Null for the main repository. */
  readonly name: string | null;
  readonly repository_url: string;
  /** The branch of the last move, then the first name of the last checkout. */
  readonly known: readonly string[];
}
function known_branches(sql: ReadSql, ticket_id: string): TicketBranches[] {
  const {
    repository_url,
    published_branch,
    further = [],
  } = read_ticket_workspace_repository(sql, ticket_id);
  if (repository_url === null) return [];
  const workspace = sql.get<{ workspace_id: string }>(
    'SELECT workspace_id FROM ticket_workspace_conversations WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1',
    [ticket_id],
  );
  const first = workspace
    ? [`ticket/${ticket_id}-workspace-${workspace.workspace_id.slice(0, 12)}`]
    : [];
  return [{ name: null, repository_url, published_branch }, ...further].map((item) => ({
    ticket_id,
    name: item.name,
    repository_url: item.repository_url,
    known: [...(item.published_branch ? [item.published_branch] : []), ...first],
  }));
}
/** The home reads GitHub with the connected account, as each machine does. */
async function origin_heads(
  database: Database,
  repository_url: string,
  names: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const repository = github_repository(repository_url);
  if (repository === null) return await listed_heads(repository_url, names);
  const starts = names.map((name) => name.replace(/\*$/, ''));
  const heads = await branch_heads(database, repository, starts);
  if (!heads) console.warn('Cannot read the pushed branches of a lost machine', 'GitHub');
  return heads ?? new Map();
}
function listed_heads(repository_url: string, names: readonly string[]) {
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
  const checkouts = database.read((sql) =>
    owners.flatMap((owner) => (owner.kind === 'ticket' ? known_branches(sql, owner.id) : [])),
  );
  const found = new Map<TicketBranches, Omit<PushedWork, 'further'>>();
  await Promise.all(
    [...Map.groupBy(checkouts, ({ repository_url }) => repository_url)].map(
      async ([url, group]) => {
        const heads = await origin_heads(
          database,
          url,
          group.flatMap(({ ticket_id, known }) => [`ticket/${ticket_id}*`, ...known]),
        );
        for (const checkout of group) {
          const { ticket_id, known } = checkout;
          const branches = [...heads.keys()].filter(
            (name) =>
              known.includes(name) || new RegExp(`^ticket/${ticket_id}(?![0-9a-z])`).test(name),
          );
          const branch =
            known.find((name) => heads.has(name)) ?? (branches.length === 1 ? branches[0]! : null);
          found.set(checkout, {
            start:
              branch === null
                ? null
                : { published_branch: branch, published_revision: heads.get(branch)! },
            branches,
          });
        }
      },
    ),
  );
  return new Map(
    [...Map.groupBy(checkouts, ({ ticket_id }) => ticket_id)].map(([ticket_id, group]) => [
      ticket_id,
      {
        ...found.get(group[0]!)!,
        further: group.slice(1).map((item) => ({ name: item.name!, ...found.get(item)! })),
      },
    ]),
  );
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
  const unborn = is_unborn_cloud_computer(tx, work.machine_id);
  const { start, branches, further } = (owner.kind === 'ticket'
    ? pushed.get(owner.id)
    : undefined) ?? { start: null, branches: [], further: [] };
  const words = [
    unborn
      ? 'The cloud computer of this work never started, so nothing was done there.'
      : `${from}, the old machine, is gone. Work of this Ticket that was not pushed is lost.`,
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
    ...further.flatMap((item) => [
      item.start === null
        ? `The checkout of ${item.name} starts new.`
        : `The checkout of ${item.name} starts from branch ${item.start.published_branch} at commit ${item.start.published_revision}.`,
      ...(item.branches.length > 1 || (item.start === null && item.branches.length)
        ? [`Origin of ${item.name} has these branches of this Ticket: ${item.branches.join(', ')}.`]
        : []),
    ]),
  ];
  // Only what a person wrote and the lost machine never fetched. What it fetched stays uncertain.
  if (work.conversation_id !== null)
    take_waiting_messages(tx, work.conversation_id, target, unborn ? {} : { sent_by: 'owner' });
  if (owner.kind !== 'chief')
    revoke_agents(tx, { ...owner, conversation_id: work.conversation_id }, now);
  write_work_destination(
    tx,
    owner,
    work,
    machine_id,
    {
      ...(start ?? { published_branch: null, published_revision: null }),
      further: further.flatMap(({ name, start }) => (start === null ? [] : [{ name, ...start }])),
    },
    now,
    words.join(' '),
    // A home that never reached the lost machine is still complete at the server.
    owner.kind === 'ticket' ? null : read_awaited_home(tx, supervisor_id(owner)),
  );
  // A stop that the lost machine never proved must not hold the messages back.
  finish_recipient_lifecycle(tx, target, begin_recipient_lifecycle(tx, target));
}

/** A cloud computer ends with its Ticket, so a Ticket that goes on needs a new one. */
export function needs_new_cloud_computer(sql: ReadSql, ticket_id: string): boolean {
  const machine_id = sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [
    ticket_id,
  ])?.machine_id;
  return (
    machine_id !== undefined &&
    was_cloud_computer(sql, machine_id) &&
    machine_is_removed(sql, machine_id)
  );
}
/** The caller holds the lock of the Ticket's conversation. */
export async function replace_cloud_computer(
  database: Database,
  system: Pick<ConversationSystem, 'leave_removed_machine'>,
  ticket_id: string,
  now: number,
): Promise<void> {
  const owner = { kind: 'ticket' as const, id: ticket_id };
  const pushed = await pushed_branches(database, [owner]);
  const { conversation_id } = database.write((tx) => {
    const work = read_work(tx, owner);
    move_account(work);
    leave_removed_machine(tx, owner, cloud_computers(database).reserve(tx), pushed, now);
    return work;
  });
  if (conversation_id !== null)
    await system.leave_removed_machine(conversation_id, { for_good: true });
}
