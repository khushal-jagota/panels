export type ChecksumManifest = Record<string, string>;

export interface ServerStatePaths {
  readonly server_root: string;
  readonly database_path: string;
  readonly connections_key_path: string;
  readonly apns_key_path?: string | null;
  readonly update_token_path?: string | null;
}

export interface ManifestOptions {
  readonly strict?: boolean;
  /** Takes each entry that is no regular file, in place of the refusal of `strict`. */
  readonly leave_out?: (relative: string) => void;
  readonly exclude?: (relative: string) => boolean;
}

export interface ServerStateManifestOptions {
  /** A copy of a running home. The copy of the saved logins has the same place beside it. */
  readonly database_copy?: string | null;
  /** Takes the path of each link or special file below `files/`, which the manifest leaves out. */
  readonly leave_out?: (relative: string) => void;
}
