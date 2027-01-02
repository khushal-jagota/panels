import type { StartingHome } from '../executor/wire.generated.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';

export { TICKET_ID_PATTERN } from './ticket_id_pattern.ts';
export const RETENTION_SECONDS = 7 * 24 * 60 * 60;
export const MIRROR_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const NPM_DEPENDENCY_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const OWNERSHIP_FILE = '.panels-workspace.json';
export interface OriginCommits {
  readonly branches_and_tags: ReadonlySet<string>;
  /** Only the exact heads count, so that no check downloads every pull request. */
  readonly pull_requests: ReadonlySet<string>;
}
export interface WorkspaceSafetyInspection {
  readonly reason: string | null;
  readonly origin_commits: ReadonlyMap<string, OriginCommits>;
}
export interface WorkspaceState {
  readonly ticket_id: string;
  readonly done_at: number | null;
  readonly is_backlogged?: boolean;
  readonly deleted: boolean;
}
export interface WorkspaceIdentity {
  readonly machine_id: string;
  readonly workspace_id: string;
}
export interface CleanupResult {
  removed: string[];
  skipped: { path: string; reason: string }[];
}
export type RetirementTarget = { path: string } | { reason: string };
export type MaybePromise<T> = T | Promise<T>;
export interface ProjectRepository {
  readonly repository_url: string | null;
  readonly published_branch?: string | null;
  readonly published_revision?: string | null;
  readonly default_branch?: string | null;
  readonly starting_branch?: string | null;
  /** What people call the main repository. Its folder is always `worktree`. */
  readonly name?: string;
  readonly further?: readonly FurtherRepository[];
}
/** For a Worker that did not ask for the repository itself. */
export const added_repository_notice = (name: string): string =>
  `The repository ${name} is now part of this Ticket. Its checkout is in the folder ${name}/, beside worktree/. If you change it, open a pull request there too.`;
/** One more repository of the Ticket. Its checkout has its name, beside `worktree`. */
export interface FurtherRepository {
  readonly name: string;
  readonly repository_url: string;
  readonly default_branch: string | null;
  readonly published_branch?: string | null;
  readonly published_revision?: string | null;
}
export interface WorkspaceOptions {
  staff_command?: boolean;
  memory_enabled?: boolean;
  starting_home?: StartingHome;
  /** A command run comes before the Worker, whose own start writes the instructions. */
  without_instructions?: boolean;
  signal?: AbortSignal;
  admit_path?: (path: string) => string;
  mirror_root?: string;
  on_fresh_copy?: (delivered: () => void) => void;
  /** The Ticket moved here. Its start must not wait for a starting branch that is gone. */
  after_move?: boolean;
  /** The ID of the last move whose files are in this Ticket folder. */
  arrived_move?: string;
  /** The agent that starts here asks first. */
  checkout_asks_first?: boolean;
  /** The Ticket folder of a call that also works in a repository outside of it. */
  ticket_folder?: string;
  /** A checkout does not start from where the Worker expects it. */
  tell_worker?: (words: string) => Promise<void>;
  defer_clone?: (finish: (signal: AbortSignal) => Promise<void>) => void;
  git_execution?: {
    readonly children: OwnedOneShotChildren;
    readonly pending_mirror?: (url: string) => Promise<void> | undefined;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly git_environment?: () => Readonly<Record<string, string>>;
  };
  snapshot_ticket_scratch?: (ticket_id: string) => MaybePromise<readonly string[]>;
  prune_ticket_scratch?: (ticket_id: string, names: readonly string[]) => MaybePromise<boolean>;
}
export interface WorkspaceCleanupOptions extends WorkspaceOptions {
  report_path?: string;
  expired_simulator_records?: readonly { ticket_id: string; udid: string }[];
  measure_size?: boolean;
  npm_dependency_cache_root?: string;
  extra_roots?: readonly string[];
  active_ticket_ids?: ReadonlySet<string>;
  apply?: boolean;
  before_remove?: (path: string) => MaybePromise<string | null>;
  /**
   * It runs under this machine's workspace custody, and only while no Worker of the Ticket is
   * busy or uncertain.
   */
  guard_in_place?: (ticket_id: string, change: () => Promise<void>) => MaybePromise<boolean>;
  guard_retirement?: (
    path: string,
    state: WorkspaceState,
    identity: WorkspaceIdentity,
    detach: () => void,
    inspect: () => Promise<string | null>,
  ) => MaybePromise<string | null>;
}
export interface RetirementOptions extends WorkspaceOptions {
  checkout_only?: boolean;
  retired_root?: string;
  identity?: WorkspaceIdentity;
}
export interface CheckoutHeads {
  branch: string;
  revision: string;
  tips: string[];
}
/** Of `worktree`, and of each further checkout by its name. */
export interface TicketHeads extends CheckoutHeads {
  further: Record<string, CheckoutHeads>;
}
export interface RecoveredMove {
  recovered_published_revision?: string;
  recovered_published_branch?: string;
  /** Older machine code did not write it. */
  recovered_move_id?: string;
}
/** `branch` without a folder: cleanup took the checkout at `revision`, or the folder is lost. */
export interface FurtherCheckout extends RecoveredMove {
  branch: string;
  revision?: string;
}
export interface WorkspaceMarker extends WorkspaceIdentity, RecoveredMove {
  further?: Record<string, FurtherCheckout>;
  checkout_kind?: 'clone';
  fresh_copy_notice?: boolean;
  /** An agent that asks first works or worked here. It never goes away again. */
  asked_first?: true;
  /** The Ticket moved here and has no checkout yet. */
  after_move?: boolean;
  temporary?: string;
  ticket_id: string;
  repository?: string | null;
  worktree?: string;
  branch?: string | null;
  preparing?: boolean;
  initial_commit?: string | null;
}
export interface DirectoryIdentity {
  readonly dev: number;
  readonly ino: number;
}
export interface RetirementRecord extends WorkspaceIdentity {
  readonly ticket_id: string;
  checkout_only?: boolean;
  build_cache?: DirectoryIdentity;
  source: string;
  target: string;
  scratch_names: readonly string[];
}
