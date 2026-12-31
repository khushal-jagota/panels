import { basename, dirname, join } from 'node:path';
import { ticket_worktree, workspace_machine_marker } from '../../files/logic/ticket_folder.ts';
import { OWNERSHIP_FILE } from '../contracts.ts';
import type {
  ProjectRepository,
  RecoveredMove,
  WorkspaceMarker,
  WorkspaceOptions,
  WorkspaceSafetyInspection,
} from '../contracts.ts';
import type { FurtherProof, WorkMoveProof } from '../../work_moves/contracts.ts';
import { pending_move, with_arrived_move } from './checkout_recovery.ts';
import { further_checkouts } from './further_folders.ts';
import {
  has_unpublished_commits,
  inspect_workspace_safety,
  stashed_work,
  unpushed_branches,
} from './safety.ts';
import { CHECKOUT_RECORD, read_checkout_record } from './checkout_record.ts';
import { admit, checkouts, entry_stat, git, json, read_workspace_machine } from './shared.ts';

/** With the 30 seconds for the last files, this stays within the 60 that the home waits. */
const ORIGIN_CHECK_LIMIT_MS = 20_000;
const NO_CHECKOUT = { published_branch: null, published_revision: null };
export interface CheckoutProof extends WorkMoveProof {
  /** What the new Worker must know when its code is not what this machine last had. */
  checkout_note?: string;
}

/** Null when nobody can reach origin, or when it has no branch yet. */
async function origin_heads(
  root: string,
  repository_url: string,
  options: WorkspaceOptions,
): Promise<ReadonlyMap<string, string> | null> {
  // The home waits for this answer, and a lost network can stay silent.
  const limit = AbortSignal.timeout(ORIGIN_CHECK_LIMIT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, limit]) : limit;
  const heads = new Map<string, string>();
  try {
    const listed = await git(root, ['ls-remote', '--', repository_url, 'HEAD', 'refs/heads/*'], {
      ...options,
      signal,
    });
    if (listed.returncode) return null;
    for (const line of listed.stdout.trim().split('\n')) {
      const [commit, ref] = line.split('\t');
      if (commit && ref) heads.set(ref, commit);
    }
  } catch {
    options.signal?.throwIfAborted();
    return null;
  }
  return heads.size ? heads : null;
}
/** The checkouts that cleanup took, as it recorded them. */
async function cleaned_checkouts(
  root: string,
  repository: ProjectRepository | null,
  options: WorkspaceOptions,
): Promise<CheckoutProof> {
  // An older home does not name the repository, so nothing can be compared.
  if (!repository?.repository_url) return NO_CHECKOUT;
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
  const { repository_url, starting_branch, default_branch } = repository;
  // Each one can wait for a lost network, so they ask at the same time.
  const [main, ...further] = await Promise.all([
    cleaned_checkout(
      root,
      record,
      { ...repository, repository_url },
      [starting_branch ?? default_branch],
      options,
    ),
    ...(repository.further ?? []).map(async (item) => {
      const kept = record.further?.[item.name];
      if (!kept?.revision) return { name: item.name, ...NO_CHECKOUT };
      const proof = await cleaned_checkout(
        root,
        { ...kept, revision: kept.revision },
        item,
        [starting_branch, item.default_branch],
        options,
      );
      return { name: item.name, ...proof };
    }),
  ]);
  const notes = [
    main.checkout_note,
    ...further.map(({ name, checkout_note }) => checkout_note && `In ${name}: ${checkout_note}`),
  ].filter((note) => note);
  const proofs = further.flatMap(({ name, published_branch, published_revision }) =>
    published_branch !== null && published_revision !== null
      ? [{ name, published_branch, published_revision }]
      : [],
  );
  return {
    published_branch: main.published_branch,
    published_revision: main.published_revision,
    ...(proofs.length ? { further: proofs } : {}),
    ...(notes.length ? { checkout_note: notes.join(' ') } : {}),
  };
}
/**
 * Cleanup took the checkout and recorded what it held. There is no work to lose here, so a lost
 * origin does not refuse the move. Without a proof, the home uses the last commit that it knows.
 */
async function cleaned_checkout(
  root: string,
  record: RecoveredMove & { branch: string; revision: string },
  repository: Pick<ProjectRepository, 'published_branch' | 'published_revision'> & {
    readonly repository_url: string;
  },
  starting_branches: readonly (string | null | undefined)[],
  options: WorkspaceOptions,
): Promise<CheckoutProof> {
  // The Ticket was elsewhere after this checkout. What the home recorded there is newer.
  if (pending_move(repository, record, options) !== null) return NO_CHECKOUT;
  const { branch, revision } = record;
  const heads = await origin_heads(root, repository.repository_url, options);
  if (heads === null)
    return {
      ...NO_CHECKOUT,
      checkout_note: `The old machine last had branch ${branch} at commit ${revision}. It could not reach origin, so nobody could check them.`,
    };
  const head = heads.get(`refs/heads/${branch}`);
  if (head !== undefined)
    return {
      published_branch: branch,
      published_revision: head,
      ...(head === revision
        ? {}
        : {
            checkout_note: `Branch ${branch} on origin is not at commit ${revision}, where the old machine left it. The checkout starts from the branch on origin, at ${head}.`,
          }),
    };
  if ([...heads.values()].includes(revision))
    return { published_branch: branch, published_revision: revision };
  const named = starting_branches.filter((name) => name != null);
  const starting = named.find((name) => heads.has(`refs/heads/${name}`)) ?? named.at(-1) ?? null;
  const gone = `Branch ${branch}, which the old machine left at commit ${revision}, is not on origin, for example after its merge.`;
  const from = starting === null ? undefined : heads.get(`refs/heads/${starting}`);
  if (from !== undefined)
    return {
      published_branch: branch,
      published_revision: from,
      checkout_note: `${gone} The checkout starts again from ${starting}, at ${from}, under the same branch name.`,
    };
  const default_head = heads.get('HEAD');
  if (default_head === undefined)
    return { ...NO_CHECKOUT, checkout_note: `${gone} Origin has no default branch.` };
  return {
    published_branch: branch,
    published_revision: default_head,
    checkout_note: `${gone}${starting === null ? '' : ` Branch ${starting} is not there either.`} The checkout starts again from the default branch of origin, at ${default_head}, under the same branch name.`,
  };
}

export async function inspect_work_move(
  root: string,
  ticket: boolean,
  options: WorkspaceOptions = {},
  repository: ProjectRepository | null = null,
): Promise<CheckoutProof> {
  root = admit(root, options);
  options = await with_arrived_move(root, options);
  const { reason, origin_commits } = await inspect_workspace_safety(
    root,
    undefined,
    new Set(),
    options,
  );
  if (reason !== null) throw new Error(reason);
  for (const checkout of await checkouts(root)) {
    const stashed = await stashed_work(checkout, options);
    if (stashed) throw new Error(stashed);
    const unpushed = await unpushed_branches(checkout, origin_commits.get(checkout), options);
    if (unpushed) throw new Error(unpushed);
  }
  const checkout = ticket_worktree(root);
  if (!ticket) return NO_CHECKOUT;
  if (!(await entry_stat(checkout))) return cleaned_checkouts(root, repository, options);
  if (!(await entry_stat(join(checkout, '.git')))) return NO_CHECKOUT;
  // The Ticket was elsewhere after this checkout. What the home recorded there is newer.
  const path = join(root, OWNERSHIP_FILE);
  const marker: Partial<WorkspaceMarker> = (await entry_stat(path))
    ? await json<WorkspaceMarker>(path)
    : {};
  const further: FurtherProof[] = [];
  for (const [name, folder] of await further_checkouts(root)) {
    const known = repository?.further?.find((item) => item.name === name) ?? null;
    if (pending_move(known, marker.further?.[name] ?? {}, options) === null)
      further.push({
        name,
        ...(await published_head(folder, origin_commits, ` of ${name}`, options)),
      });
  }
  return {
    ...(pending_move(repository, marker, options) === null
      ? await published_head(checkout, origin_commits, '', options)
      : NO_CHECKOUT),
    ...(further.length ? { further } : {}),
  };
}
async function published_head(
  checkout: string,
  origin_commits: WorkspaceSafetyInspection['origin_commits'],
  of_repository: string,
  options: WorkspaceOptions,
): Promise<{ published_branch: string; published_revision: string }> {
  const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
  const revision = await git(checkout, ['rev-parse', 'HEAD'], options);
  if (branch.returncode || revision.returncode)
    throw new Error(`Cannot identify the published Ticket branch${of_repository}.`);
  const published_branch = branch.stdout.trim();
  const published_revision = revision.stdout.trim();
  // Recheck the captured HEAD against the same advertisement. The local branch
  // can advance after the safety check, but it need not share a remote ref name.
  const published = origin_commits.get(checkout);
  if (!published) throw new Error(`Cannot verify the published Ticket revision${of_repository}.`);
  if ((await has_unpublished_commits(checkout, [published_revision], published, options)) !== false)
    throw new Error(`Push the current Ticket branch${of_repository} before the move.`);
  return { published_branch, published_revision };
}
