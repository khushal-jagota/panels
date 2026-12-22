import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';

export { TICKET_ID_PATTERN } from './ticket_id_pattern.ts';
export const RETENTION_SECONDS = 7 * 24 * 60 * 60;
export const MIRROR_RETENTION_SECONDS = 30 * 24 * 60 * 60;
/** An npm dependency cache entry unused this long goes, like a mirror. */
export const NPM_DEPENDENCY_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const OWNERSHIP_FILE = '.panels-workspace.json';
export interface WorkspaceSafetyInspection {
  readonly reason: string | null;
  /** checkout path → advertised full ref name → revision */
  readonly advertised_refs: ReadonlyMap<string, ReadonlyMap<string, string>>;
}
export interface WorkspaceState {
  readonly ticket_id: string;
  readonly done_at: number | null;
  /** Only the private cache is eligible while a Ticket is backlogged. */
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
}
export interface WorkspaceOptions {
  signal?: AbortSignal;
  admit_path?: (path: string) => string;
  /** Cache folder for Project repository mirrors. Without it, clones use origin only. */
  mirror_root?: string;
  /** A missing checkout had neither a recorded commit nor a branch on origin. */
  on_fresh_copy?: (delivered: () => void) => void;
  /** The Ticket moved here. Its start must not wait for a starting branch that is gone. */
  after_move?: boolean;
  /** The checkout starts from origin's default branch, because the starting branch is gone. */
  on_default_branch?: (words: string) => Promise<void>;
  /** A new clone can overlap transport setup after the Ticket home is prepared. */
  defer_clone?: (finish: (signal: AbortSignal) => Promise<void>) => void;
  git_execution?: {
    readonly children: OwnedOneShotChildren;
    /** A cache fill may be underway on this machine. Only the matching repository waits. */
    readonly pending_mirror?: (url: string) => Promise<void> | undefined;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
  };
  snapshot_ticket_scratch?: (ticket_id: string) => MaybePromise<readonly string[]>;
  prune_ticket_scratch?: (ticket_id: string, names: readonly string[]) => MaybePromise<boolean>;
}
export interface WorkspaceCleanupOptions extends WorkspaceOptions {
  /** Where the pass writes its report. Defaults to beside the Ticket folder. */
  report_path?: string;
  expired_simulator_records?: readonly { ticket_id: string; udid: string }[];
  measure_size?: boolean;
  /** The machine's npm dependency cache. Cleanup removes its entries unused for 30 days. */
  npm_dependency_cache_root?: string;
  extra_roots?: readonly string[];
  active_ticket_ids?: ReadonlySet<string>;
  apply?: boolean;
  before_remove?: (path: string) => MaybePromise<string | null>;
  /**
   * Runs a change to a folder in place, without retirement. It runs under this machine's
   * workspace custody, and only while no Worker of the Ticket is busy or uncertain. Returns
   * whether the change ran.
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
export interface RecoveredMove {
  recovered_published_revision?: string;
  recovered_published_branch?: string;
}
export interface WorkspaceMarker extends WorkspaceIdentity, RecoveredMove {
  checkout_kind?: 'clone';
  fresh_copy_notice?: boolean;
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
  /** A detached build cache has no checkout, scratch, or logs to recover. */
  build_cache?: DirectoryIdentity;
  source: string;
  target: string;
  scratch_names: readonly string[];
}
