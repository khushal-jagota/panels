/** Mac-owned runtime settings. Protocol types remain with the shared wire owner. */
import fs from 'node:fs';
import { ExecutorValidationError } from '../protocol_errors.ts';
import { validate_server_address } from '../../server_link/logic.ts';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { homedir } from 'node:os';
import { resolve_path_sync } from '../../core/path_resolution.ts';
import { safe_component } from './file_metadata.ts';
import { ManagerWorkspaces } from './manager_workspaces.ts';
import { STOP_SECONDS } from '../../worker_supervision/config.ts';
import { UNIT_TIMEOUT_STOP_SECONDS } from '../../lifecycle/configuration.ts';
import {
  default_executor_root,
  executor_socket_path,
  expand_executor_path,
  python_executor_root,
} from './root_paths.ts';
export {
  MACHINE_AWAY_AFTER_SECONDS,
  MAX_WORKSPACE_STATES_BYTES,
  MAX_WORKSPACE_STATE_IDS,
} from '../configuration.ts';
export {
  MAX_ENVELOPE_BYTES,
  FILE_CHUNK_BYTES,
  MAX_ITEM_BATCH_ITEMS,
  TRANSFER_CHUNK_BYTES,
  COMMAND_POLL_HOLD_SECONDS,
  MAX_COMMAND_OUTCOMES_PER_REPORT,
  MAX_COMMAND_OUTCOME_REPORT_BYTES,
  MAX_ITEM_BATCH_BYTES,
  MAX_MACHINE_UPDATE_RESPONSE_BYTES,
  FILE_TRANSFER_STALL_SECONDS,
  LEASE_INTERVAL_SECONDS,
  LEASE_CONTINUITY_SECONDS,
  MAX_MAILBOX_POLL_COMMANDS,
  MAX_MAILBOX_POLL_BYTES,
  STEER_DELIVERY_LIMIT_SECONDS,
  MAX_MAC_RUNTIME_ARCHIVE_BYTES,
  MAX_MAC_RUNTIME_EXPANDED_BYTES,
  MAX_MAC_RUNTIME_MANIFEST_BYTES,
  MAX_MACHINE_UPDATE_DETAIL_CHARACTERS,
  MAC_RUNTIME_ARCHIVE_NAME,
  MAC_RUNTIME_MANIFEST_NAME,
  MACHINE_UPDATE_SCHEMA_VERSION,
} from '../../execution_configuration.ts';

export const MAX_TOOL_DETAIL_CHARACTERS = 64 * 1024;
export const FILE_MODIFIED_WINDOW_NS = 2_000_000_000;
// Keep a week of retries after the normal seven-day Ticket folder lifetime.
export const SIMULATOR_RETRY_SECONDS = 14 * 24 * 60 * 60;
// Five minutes offline, then two minutes for discovery, retry backoff, and the answer.
export const CLI_RESULT_TIMEOUT_SECONDS = 420;
// Above the time that the CLI waits, so an agent that still waits never gets this refusal.
export const RELAYED_COMMAND_LIMIT_SECONDS = 600;
export const CLI_READ_RETRY_SECONDS = 1;
export const CLI_TRANSPORT_RESERVE_SECONDS = 5;
export const REQUEST_TIMEOUT_SECONDS = 30;
export const HTTP_CONNECT_TIMEOUT_SECONDS = 10;
export const MAX_OUTBOX_SENDERS = 4;
/** The home waits 60 seconds for a move's source check, and the Git check needs the rest. */
export const MOVE_FILES_SENT_LIMIT_SECONDS = 30;
/** The home asks again at once while files move. A later question belongs to a new move. */
export const MOVE_QUESTION_GAP_SECONDS = 10;
export const MAX_ARTIFACT_UPLOADS = 2;
/** Tries to bring a moved Ticket's files in one start. The next start tries again. */
export const TICKET_FILES_MAX_ATTEMPTS = 4;
/** Where a moved home is built, below the home itself. */
export const HOME_ARRIVING_FOLDER = '.arriving-files/home';
/** The longest name of one file on Linux and macOS. */
export const MAX_NAME_BYTES = 255;
/** A moved Ticket's files leave at least this much disk free on the new machine. */
export const TICKET_FILES_FREE_BYTES = 1024 ** 3;
// Contact with the home that one bad item can use before later items pass it.
export const OUTBOX_ITEM_DELIVERY_SECONDS = 420;
export const OUTBOX_RETRY_INITIAL_SECONDS = 1;
export const OUTBOX_RETRY_MAX_SECONDS = 60;
export const CONNECTION_FAILURE_LOG_INTERVAL_SECONDS = 60;
// Only during reconnect. A prolonged outage falls back to the ordinary lease interval.
export const RECONNECT_LEASE_SECONDS = 0.25;
export const ACTIVATION_LEASE_SECONDS = 1;
export const RECONNECT_WINDOW_SECONDS = 30;
export const LEASE_TIMEOUT_SECONDS = 10;
export const HOME_PING_MILLISECONDS = 2_000;
export const MAX_LEASE_WAITING_CONVERSATIONS = 64;
export const MIRROR_WARMUP_SECONDS = 60;
export const NETWORK_MIRROR_WARMUP_SECONDS = 5;
export const COMMAND_POLL_TIMEOUT_SECONDS = 60;
export const COMMAND_OUTCOME_TIMEOUT_SECONDS = 10;
export const ITEM_BATCH_TIMEOUT_SECONDS = 30;
export const INPUT_DOWNLOAD_RETRY_INITIAL_SECONDS = 1;
export const INPUT_DOWNLOAD_MAX_ATTEMPTS = 3;
export const LIVE_READ_TIMEOUT_SECONDS = 25;
/** The start of an agent waits for this answer. */
export const COMMIT_AUTHOR_TIMEOUT_SECONDS = 10;

export interface MachineHttpConnectorSettings {
  readonly limit: number;
  readonly force_close: boolean;
  readonly keepalive_timeout: number | null;
}
function connector(limit: number, force_close = false, keepalive_timeout: number | null = null) {
  return Object.freeze({ limit, force_close, keepalive_timeout });
}
export const MACHINE_LEASE_CONNECTOR = connector(1, true);
export const MACHINE_POLL_CONNECTOR = connector(1, true);
export const MACHINE_OUTCOME_CONNECTOR = connector(2, true);
export const MACHINE_ITEMS_CONNECTOR = connector(0, false, 15);
export const MACHINE_DOWNLOADS_CONNECTOR = connector(0, false, 15);
export const MACHINE_READS_CONNECTOR = connector(4, false, 15);
/** A service can take minutes, so its calls hold up nothing else and each other never. */
export const MACHINE_SERVICES_CONNECTOR = connector(0, false, 15);
export const MACHINE_FAILURES_CONNECTOR = connector(4, false, 5);
export const MACHINE_GITHUB_CONNECTOR = connector(0, false, 15);

export const EXECUTOR_ROOT_ENV = 'REGULAR_STAFF_EXECUTOR_ROOT';
export const EXECUTOR_CHILD_ID_ENV = 'REGULAR_STAFF_EXECUTOR_CHILD_ID';
export const EXECUTOR_CAPABILITY_ENV = 'REGULAR_STAFF_EXECUTOR_CAPABILITY';
/** The process that starts the agents. A `staff` command looks at its own parents up to this one. */
export const EXECUTOR_PROCESS_ENV = 'REGULAR_STAFF_EXECUTOR_PROCESS';
export const NATIVE_SKILLS_DIR_ENV = 'REGULAR_STAFF_NATIVE_SKILLS_DIR';

export const MACHINE_RUNTIME_UPDATE_EXIT_CODE = 75;
export const MACHINE_SERVICE_TRIAL_FILE = 'machine-service-trial.json';
export const MACHINE_SERVICE_TRIAL_ENV = 'REGULAR_STAFF_EXECUTOR_MACHINE_SERVICE_TRIAL';
export const MACHINE_WORKER_APP_ENV = 'REGULAR_STAFF_EXECUTOR_WORKER_LAUNCHER';
export const MACHINE_RUNTIME_CHILD_ENV = 'REGULAR_STAFF_EXECUTOR_RUNTIME_CHILD';
export const MACHINE_RUNTIME_READY_ENV = 'REGULAR_STAFF_EXECUTOR_RUNTIME_READY';
export const MACHINE_RUNTIME_HANDOFF_ENV = 'REGULAR_STAFF_EXECUTOR_RUNTIME_HANDOFF';
export const MACHINE_UPDATE_POLL_SECONDS = 1;
export const MACHINE_DOWNLOAD_RETRY_INITIAL_SECONDS = 5;
export const MACHINE_DOWNLOAD_RETRY_MAX_SECONDS = 300;
export const MACHINE_RUNTIME_READY_TIMEOUT_SECONDS = 60;
/** Inside the ready limit, so the update stops with this step's own reason. */
export const KEEP_RELEASE_AGENTS_TIMEOUT_SECONDS = 45;
/** The whole stop limit of the machine service, and then its end. */
export const MACHINE_SERVICE_STOP_TIMEOUT_SECONDS = UNIT_TIMEOUT_STOP_SECONDS + 20;
export const MACHINE_UPDATE_TERMINATE_SECONDS = 10;
export const LINUX_UPDATE_TERMINATE_SECONDS = STOP_SECONDS + 10;

/** The server's own folders, when machine code works in them over the local link. */
export interface ServerFolders {
  readonly tickets: string;
  readonly chief: string;
  readonly managers: string;
}
/** Persistent paths only. Construction opens neither a journal nor an outbox. */
export class ExecutorPaths {
  readonly root: string;
  /** Set only for the server's own machine code, on the local link with the home identity. */
  readonly server_folders: ServerFolders | null;
  readonly manager_workspaces: ManagerWorkspaces;
  constructor(root: string, server_folders: ServerFolders | null = null) {
    this.root = root;
    this.server_folders = server_folders;
    this.manager_workspaces = new ManagerWorkspaces(root);
  }
  get workspace(): string {
    return join(this.root, 'workspace');
  }
  get spool(): string {
    return join(this.root, 'spool');
  }
  /** The Tickets root: one folder per Ticket that runs on this machine. */
  get ticket_folders(): string {
    return this.server_folders?.tickets ?? join(this.root, 'artifacts', 'tickets');
  }
  get chief_home(): string {
    return this.server_folders?.chief ?? join(this.root, 'chief');
  }
  /** A former home can still have sessions tied to this private tree. */
  get former_manager_root(): string | null {
    const root = this.server_folders?.managers;
    return root && basename(root) === 'sprint-items' ? root : null;
  }
  /** New Manager homes always start under a canonical root. */
  get managers(): string {
    const former = this.former_manager_root;
    return former === null
      ? (this.server_folders?.managers ?? join(this.root, 'managers'))
      : join(dirname(former), 'managers');
  }
  manager_home(manager_id: string): string {
    const id = safe_component(manager_id);
    const folder = this.manager_workspaces.existing_folder(id) ?? id;
    const former = this.former_manager_root;
    if (former !== null) {
      const saved = join(former, folder);
      if (fs.lstatSync(saved, { throwIfNoEntry: false })) return saved;
    }
    return join(this.managers, folder);
  }
  get message_files_anchor(): string {
    return join(this.root, 'artifacts', 'message-files.db');
  }
  get skills(): string {
    return join(this.root, 'skills');
  }
  /** The server ordered the removal of this machine. No agent starts while this file exists. */
  get removal_order(): string {
    return join(this.root, 'removal.json');
  }
  get departed_homes(): string {
    return join(this.root, 'departed-homes');
  }
  get run(): string {
    return join(this.root, 'run');
  }
  get ipc_socket(): string {
    return executor_socket_path(this.root);
  }
}
function refuse_configuration(message: string): never {
  throw new ExecutorValidationError(message);
}
function inode(path: string): readonly [bigint, bigint] | null {
  try {
    const status = fs.statSync(path, { bigint: true });
    return [status.dev, status.ino];
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}
export function executor_paths(environment: NodeJS.ProcessEnv = process.env): ExecutorPaths {
  const home = environment.HOME ?? homedir();
  if (!home || !isAbsolute(home)) refuse_configuration('executor HOME must be an absolute path');
  const configured = (environment[EXECUTOR_ROOT_ENV] ?? '').trim();
  const root = configured
    ? expand_executor_path(configured, environment)
    : default_executor_root(home, environment.XDG_DATA_HOME);
  const resolved = resolve_path_sync(root);
  const legacy = resolve_path_sync(python_executor_root(home, environment.XDG_DATA_HOME));
  if (path_is_within(legacy, resolved))
    refuse_configuration('TypeScript executor root must be separate from the Python executor root');
  const legacy_inode = inode(legacy);
  if (legacy_inode !== null) {
    // Native case-insensitive aliases need not change spelling during symlink resolution.
    // Missing tails still descend from an existing parent, so inspect every ancestor.
    for (let path = resolved; ; path = dirname(path)) {
      const actual = inode(path);
      if (actual !== null && actual[0] === legacy_inode[0] && actual[1] === legacy_inode[1])
        refuse_configuration(
          'TypeScript executor root must be separate from the Python executor root',
        );
      if (path === dirname(path)) break;
    }
  }
  return new ExecutorPaths(resolved);
}

export function validate_executor_launch(
  executor_id: string,
  application_revision: string,
  server_url: string,
): void {
  if (!/^[A-Za-z0-9_.:-]{1,128}(?![\s\S])/u.test(executor_id) || !application_revision.trim())
    refuse_configuration('invalid explicit executor HTTPS launch configuration');
  validate_server_address(server_url);
}
