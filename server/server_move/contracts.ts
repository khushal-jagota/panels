import type { ChecksumManifest } from '../environments/server_state/contracts.ts';
import { INSTALLED_NAMES } from '../installation/names.ts';

export type ServerMovePlatform = 'darwin' | 'linux';

export type ServerMovePhase =
  'preparing' | 'copying' | 'paused' | 'committing' | 'moved' | 'failed';
export const SERVER_MOVE_ACTIVE_PHASES: ReadonlySet<ServerMovePhase> = new Set([
  'preparing',
  'copying',
  'paused',
  'committing',
]);

export interface ServerMoveRequest {
  readonly server_url: string;
  readonly port: number;
}

export interface ServerMoveView {
  readonly move_id: string;
  readonly target_machine_id: string;
  readonly server_url: string;
  readonly port: number;
  readonly phase: ServerMovePhase;
  readonly failure: string | null;
  /** One plain sentence about something that the person must still do, otherwise null. */
  readonly note: string | null;
  readonly started_at_ms: number;
  readonly updated_at_ms: number;
}

export interface ServerMovePackage {
  readonly platform: ServerMovePlatform;
  readonly revision: string;
  readonly archive_sha256: string;
  readonly archive_size: number;
}

export interface ServerMoveIngress {
  readonly provider: string;
  readonly allowed_login: string;
}

/**
 * The run record lives outside the database and the state inventory, so a restart of the old
 * server reads it.
 */
export interface ServerMoveAttempt extends ServerMoveView {
  readonly platform: ServerMovePlatform;
  readonly revision: string;
  readonly server_id: string;
  readonly move_number: number;
  readonly package: ServerMovePackage | null;
  readonly trusted_ingress: ServerMoveIngress | null;
  readonly settings: Readonly<Record<string, string>>;
  readonly local_settings: readonly string[];
  /** When writes closed. The phase is still copying until the copy is complete. */
  readonly paused_at_ms: number | null;
}

export interface ServerMoveInstruction {
  readonly move_id: string;
  readonly phase: ServerMovePhase;
  readonly server_url: string;
  readonly port: number;
  readonly server_id: string;
  readonly move_number: number;
  readonly package: ServerMovePackage | null;
  readonly trusted_ingress: ServerMoveIngress | null;
  /** The old server's own settings, by the names in `core/moved_settings.ts`. */
  readonly settings: Readonly<Record<string, string>>;
  /** The names of the settings that stay behind, because they name a service on the old machine. */
  readonly local_settings: readonly string[];
}

/** Links and special files below `files/` stay on the old machine. */
export interface ServerMoveLeftOut {
  readonly count: number;
  /** The first ones. */
  readonly names: readonly string[];
}
export interface ServerMoveFiles {
  readonly complete: boolean;
  readonly manifest: ChecksumManifest;
  readonly left_out?: ServerMoveLeftOut;
}

export type ServerMoveReport =
  { readonly state: 'checked' } | { readonly state: 'failed'; readonly reason: string };
/** The old server answers `commit: true` only after it wrote the committing phase. */
export interface ServerMoveReportReply {
  readonly commit: boolean;
}

export interface ServerMoveHeldMarker {
  readonly move_id: string;
  readonly target_machine_id: string;
  readonly server_url: string;
  readonly server_id: string;
  readonly move_number: number;
}

/**
 * The old server answers the server link with the same identity and move number, so this route
 * proves the address reaches the held new server.
 */
export interface ServerMoveHeldIdentity {
  readonly move_id: string;
}
export const SERVER_MOVE_HELD_IDENTITY_PATH = '/api/server-move/held';

export interface ServerMoveProbeJob {
  readonly job_id: string;
  readonly nonce: string;
}
export interface ServerMoveProbeAnswer {
  readonly answered: true;
}
/**
 * `POST /api/executor/server-move/held/commit` with
 * `{ move_id, old_command, left_out, local_settings }`. `old_command` is the path of a `panels` command that goes on to open the old server, or null. `left_out` is
 * absent when the move left nothing out.
 */
export interface ServerMoveCommitReply {
  readonly server_id: string;
  readonly move_number: number;
}

export interface ServerMoveInstallRequest {
  readonly command: 'install';
  readonly root: string;
  readonly service: string;
  readonly port: number;
  readonly archive: string;
  readonly archive_sha256: string;
  readonly revision: string;
  readonly data_directory: string;
  readonly trusted_ingress: ServerMoveIngress | null;
  readonly settings: Readonly<Record<string, string>>;
  readonly held: ServerMoveHeldMarker;
}
export interface ServerMoveInstallResult {
  readonly root: string;
  readonly data_directory: string;
  readonly executor_link: string;
}
export interface ServerMoveRemoveRequest {
  readonly command: 'remove';
  readonly root: string;
  readonly service: string;
}

export const SERVER_MOVE_ATTEMPT_FILE = 'move-attempt.json';
export const SERVER_MOVE_HELD_FILE = 'move-held.json';
export const SERVER_MOVE_DIRECTORY = 'server-move';
/**
 * Agent commands wait for the home only CLI_RESULT_TIMEOUT_SECONDS, so the pause of a move must
 * end before that.
 */
export const SERVER_MOVE_PAUSE_LIMIT_SECONDS = 300;
export const SERVER_MOVE_DEFAULT_SERVICE = INSTALLED_NAMES.home_service.newest;
