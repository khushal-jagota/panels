export const MACHINE_AWAY_AFTER_SECONDS = 60;
export const MAX_ENVELOPE_BYTES = 1024 * 1024;
export const MAX_WORKSPACE_STATES_BYTES = 16 * 1024;
export const MAX_WORKSPACE_STATE_IDS = 64;
export const FILE_CHUNK_BYTES = 256 * 1024;
export const MAX_FILES_PER_PUBLICATION_TRANSACTION = 32;
export const MAX_ITEM_BATCH_ITEMS = 32;
export const MACHINE_ITEM_RETRY_LATER_SECONDS = 20;
export const TRANSFER_CHUNK_BYTES = 64 * 1024;
export const COMMAND_POLL_HOLD_SECONDS = 50;
export const LEASE_SERVER_LIMIT_SECONDS = 5;
export const COMMAND_OUTCOME_SERVER_LIMIT_SECONDS = 5;
export const MAX_COMMAND_OUTCOMES_PER_REPORT = 32;
export const MAX_COMMAND_OUTCOME_REPORT_BYTES = 4 * 1024 * 1024;
export const MAX_ITEM_BATCH_BYTES = 4 * 1024 * 1024;
export const LIVE_READ_SERVER_LIMIT_SECONDS = 20;
export const LIVE_EVENT_SERVER_LIMIT_SECONDS = 5;
export const MAX_LIVE_EVENTS_PER_BATCH = 64;
export const MAX_MACHINE_UPDATE_RESPONSE_BYTES = 64 * 1024;
export const EXECUTOR_HANDOVER_CLOSE_PATH = '/api/executor/credential/handover/close';
export const FILE_TRANSFER_STALL_SECONDS = 60;
/** A list of a Ticket's files says that it is alive while the home hashes a large file. The machine
 * ends a silent list after `FILE_TRANSFER_STALL_SECONDS`. */
export const TICKET_FILE_LIST_SIGN_SECONDS = 15;
/** Before the second try of a read that a disk failed. */
export const READ_AGAIN_SECONDS = 1;
/** The longest time that a move waits while the old machine still sends the Ticket's files. */
export const WORK_MOVE_FILES_LIMIT_SECONDS = 1800;
export const LEASE_INTERVAL_SECONDS = 10;
export const LEASE_CONTINUITY_SECONDS = 25;
export const CONTACT_FLUSH_INTERVAL_SECONDS = 10;
export const HELD_POLL_EVIDENCE_MS = LEASE_INTERVAL_SECONDS * 1500;
export const MAX_MAILBOX_POLL_COMMANDS = 32;
export const MAX_MAILBOX_POLL_BYTES = 4 * 1024 * 1024;
export const STEER_DELIVERY_LIMIT_SECONDS = 10;
/** A stop that failed is repeated after this time, while its machine is present. */
export const STOP_REPEAT_SECONDS = 60;
export const CLEANUP_RECHECK_TIMEOUT_SECONDS = 30;
export const DRAIN_RETRY_INITIAL_SECONDS = 1;
export const DRAIN_RETRY_MAX_SECONDS = 60;
/** After the machine's 18 s for one card, and before the 20 s at which the home answers the app. */
export const MODEL_LIST_LIMIT_SECONDS = 19;
export const BACKEND_CONTROL_LIMIT_SECONDS = 60;
/** The Ticket's machine fetches the request, finds the listener and opens the relay. This
 * stays under the CLI's 30-second limits, so the Chief hears the outcome. */
export const PREVIEW_REGISTRATION_LIMIT_SECONDS = 20;
/** A machine's first transcript scan builds its cache. It stays within the browser's 120 s scan limit. */
export const USAGE_SUMMARY_LIMIT_SECONDS = 110;
export const CATALOG_CLEANUP_SECONDS = 2;
export const MAC_AGENT_PROCESS_PROBE_TIMEOUT_SECONDS = 10;
export const MAC_AGENT_PROCESS_POLL_MS = 100;
export const MAC_AGENT_PROCESS_KILL_WAIT_SECONDS = 2;

/** Node timers cap delays at a signed 32-bit millisecond value; longer waits need rechecks. */
export const MAX_MAILBOX_WAIT_MS = 2 ** 31 - 1;

/** Shared Mac update manifest contract version. */
export const MACHINE_UPDATE_SCHEMA_VERSION = 1;
