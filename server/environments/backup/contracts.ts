export type ManagedRootName = 'files' | 'worker-settings' | 'skills' | 'connections' | 'memory';
export type CapturedRootName = Exclude<ManagedRootName, 'files'>;

export interface ManagedFilesEvidence {
  readonly roots: readonly string[];
  readonly manifest_sha256: string;
}
export interface SnapshotMetadata {
  readonly format: 'panels-backup-v2';
  readonly created_at: string;
  readonly deployed_revision: string;
  readonly sha256: string;
  readonly verified: true;
  readonly managed_files?: ManagedFilesEvidence;
}
export type ManagedFilesManifest = Record<string, Record<string, string>>;

export interface RestoreOptions {
  readonly live_stopped: boolean;
  /**
   * Keep the logins of connected services that are on the home, if they open. A service can have
   * replaced those in the snapshot. An update that goes back leaves this out, because the older
   * connector cannot always read what the newer one wrote.
   */
  readonly keep_live_logins?: boolean;
  /** A return after a failed update, and not a restore that a person asked for. */
  readonly failed_update?: boolean;
  /** Changes the checked copy before it replaces the database. Without it, the copy is exact. */
  readonly prepare_copy?: (copy_path: string, database_path: string) => Promise<void>;
}
