export type ManagedRootName = 'files' | 'worker-settings' | 'skills' | 'memory';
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
  /** A return after a failed update, and not a restore that a person asked for. */
  readonly failed_update?: boolean;
}
