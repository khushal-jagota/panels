/** Check the source in place. This never changes or removes its work. */
import { basename, dirname, join } from 'node:path';
import { ticket_worktree, workspace_machine_marker } from '../../files/logic/ticket_folder.ts';
import type { ProjectRepository, WorkspaceOptions } from '../contracts.ts';
import type { WorkMoveProof } from '../../work_moves/contracts.ts';
import { inspect_workspace_safety } from './safety.ts';
import { CHECKOUT_RECORD, read_checkout_record } from './checkout_record.ts';
import { admit, entry_stat, git, read_workspace_machine } from './shared.ts';

const NO_CHECKOUT = { published_branch: null, published_revision: null };
export interface CheckoutProof extends WorkMoveProof {
  /** What the new Worker must know when its code is not what this machine last had. */
  checkout_note?: string;
}

/**
 * Cleanup took the checkout and recorded what it held. Origin decides what still counts, so the
 * answer is a commit that a branch on origin holds now, which each machine can fetch.
 */
async function cleaned_checkout(
  root: string,
  repository: ProjectRepository | null,
  options: WorkspaceOptions,
): Promise<CheckoutProof> {
  const tickets = dirname(root);
  // A folder that only holds the home's files can have the record of another machine.
  const record =
    (await entry_stat(join(root, CHECKOUT_RECORD))) &&
    (await entry_stat(workspace_machine_marker(tickets)))
      ? await read_checkout_record(root, {
          ticket_id: basename(root),
          machine_id: read_workspace_machine(tickets),
        })
      : null;
  if (!record) return NO_CHECKOUT;
  const { branch, revision } = record;
  // An older home does not name the repository.
  if (!repository?.repository_url)
    return { published_branch: branch, published_revision: revision };
  const listed = await git(
    root,
    ['ls-remote', '--', repository.repository_url, 'HEAD', 'refs/heads/*'],
    options,
  );
  if (listed.returncode)
    throw new Error('Cannot check the Ticket branch on origin. Try the move again later.');
  const heads = new Map<string, string>();
  for (const line of listed.stdout.trim().split('\n')) {
    const [commit, ref] = line.split('\t');
    if (commit && ref) heads.set(ref, commit);
  }
  if ([...heads.values()].includes(revision))
    return { published_branch: branch, published_revision: revision };
  const head = heads.get(`refs/heads/${branch}`);
  if (head)
    return {
      published_branch: branch,
      published_revision: head,
      checkout_note: `Branch ${branch} on origin is not at commit ${revision}, where the old machine left it. The checkout starts from the branch on origin, at ${head}.`,
    };
  const starting = repository.starting_branch ?? repository.default_branch ?? null;
  const start = heads.get(starting === null ? 'HEAD' : `refs/heads/${starting}`);
  if (!start) throw new Error(`Cannot find ${starting ?? 'the default branch'} on origin.`);
  return {
    published_branch: branch,
    published_revision: start,
    checkout_note: `Branch ${branch} is no longer on origin, for example after its merge. The checkout starts again from ${starting ?? 'the default branch'}, at ${start}, under the same branch name.`,
  };
}

export async function inspect_work_move(
  root: string,
  ticket: boolean,
  options: WorkspaceOptions = {},
  repository: ProjectRepository | null = null,
): Promise<CheckoutProof> {
  root = admit(root, options);
  const { reason, advertised_refs } = await inspect_workspace_safety(
    root,
    undefined,
    new Set(),
    options,
  );
  if (reason !== null) throw new Error(reason);
  const checkout = ticket_worktree(root);
  if (!ticket) return NO_CHECKOUT;
  if (!(await entry_stat(checkout))) return cleaned_checkout(root, repository, options);
  // A non-repository Ticket has an ordinary empty worktree folder.
  if (!(await entry_stat(join(checkout, '.git')))) return NO_CHECKOUT;
  const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
  const revision = await git(checkout, ['rev-parse', 'HEAD'], options);
  if (branch.returncode || revision.returncode)
    throw new Error('Cannot identify the published Ticket branch.');
  const published_branch = branch.stdout.trim();
  const published_revision = revision.stdout.trim();
  // Recheck the captured HEAD against the same advertisement. The local branch
  // can advance after the safety check, but it need not share a remote ref name.
  const remote_revisions = [...new Set(advertised_refs.get(checkout)?.values() ?? [])];
  if (!remote_revisions.length) throw new Error('Cannot verify the published Ticket revision.');
  const unpublished = await git(
    checkout,
    ['rev-list', '-n', '1', published_revision, '--not', ...remote_revisions],
    options,
  );
  if (unpublished.returncode || unpublished.stdout.trim())
    throw new Error('Push the current Ticket branch before the move.');
  return { published_branch, published_revision };
}
