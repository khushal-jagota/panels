import { FILE_TRANSFER_STALL_SECONDS, LEASE_INTERVAL_SECONDS } from '../execution_configuration.ts';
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
  MACHINE_UPDATE_SCHEMA_VERSION,
} from '../execution_configuration.ts';

export const MACHINE_AWAY_AFTER_SECONDS = 60;
export const MAX_WORKSPACE_STATES_BYTES = 16 * 1024;
export const MAX_WORKSPACE_STATE_IDS = 64;
export const MACHINE_ITEM_RETRY_LATER_SECONDS = 20;
export const LEASE_SERVER_LIMIT_SECONDS = 5;
export const COMMAND_OUTCOME_SERVER_LIMIT_SECONDS = 5;
export const LIVE_READ_SERVER_LIMIT_SECONDS = 20;
/** A list of a Ticket's files says that it is alive while the home hashes a large file. The machine
 * ends a silent list after `FILE_TRANSFER_STALL_SECONDS`. */
export const TICKET_FILE_LIST_SIGN_SECONDS = 15;
/** Before the second try of a read that a disk failed. */
export const READ_AGAIN_SECONDS = 1;
/** The longest time that a move waits while the old machine still sends the Ticket's files. */
export const WORK_MOVE_FILES_LIMIT_SECONDS = 1800;
export const CONTACT_FLUSH_INTERVAL_SECONDS = 10;
export const HELD_POLL_EVIDENCE_MS = LEASE_INTERVAL_SECONDS * 1500;
/** A stop that failed is repeated after this time, while its machine is present. */
export const STOP_REPEAT_SECONDS = 60;
export const CLEANUP_RECHECK_TIMEOUT_SECONDS = 30;
export const DRAIN_RETRY_INITIAL_SECONDS = 1;
export const DRAIN_RETRY_MAX_SECONDS = 60;
/** The machine has 55 seconds. Its answer can arrive after the HTTP response. */
export const MODEL_LIST_LIMIT_SECONDS = 60;
export const BACKEND_CONTROL_LIMIT_SECONDS = 60;
/** The Ticket's machine fetches the request, finds the listener and opens the relay. This
 * stays under the CLI's 30-second limits, so the Chief hears the outcome. */
export const PREVIEW_REGISTRATION_LIMIT_SECONDS = 20;
/** The first request installs and starts the helper on the Mac. */
export const MAC_SOURCES_LIMIT_SECONDS = 45;
/** A usage read has no limit of its own. The home checks this often that its machine is still there. */
export const USAGE_SUMMARY_PRESENCE_CHECK_SECONDS = 30;
export const CATALOG_CLEANUP_SECONDS = 2;
export const MAC_AGENT_PROCESS_PROBE_TIMEOUT_SECONDS = 10;

/** Node timers cap delays at a signed 32-bit millisecond value; longer waits need rechecks. */
export const MAX_MAILBOX_WAIT_MS = 2 ** 31 - 1;

/** Shared Mac update manifest contract version. */
