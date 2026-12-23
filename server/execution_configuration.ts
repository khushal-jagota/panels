export const PROTOCOL_VERSION = 28;
/** Adjacent releases differ by at most one protocol version, and each accepts the other's. */
export const MIN_SUPPORTED_PROTOCOL_VERSION = PROTOCOL_VERSION - 1;
export const MAX_SUPPORTED_PROTOCOL_VERSION = PROTOCOL_VERSION + 1;
export const SPOOL_FORMAT_VERSION = 5;

/** Limits that the home and machine code must both apply. */
export const MAX_ENVELOPE_BYTES = 1024 * 1024;
export const FILE_CHUNK_BYTES = 256 * 1024;
export const MAX_ITEM_BATCH_ITEMS = 32;
export const TRANSFER_CHUNK_BYTES = 64 * 1024;
export const COMMAND_POLL_HOLD_SECONDS = 50;
export const MAX_COMMAND_OUTCOMES_PER_REPORT = 32;
export const MAX_COMMAND_OUTCOME_REPORT_BYTES = 4 * 1024 * 1024;
export const MAX_ITEM_BATCH_BYTES = 4 * 1024 * 1024;
export const MAX_MACHINE_UPDATE_RESPONSE_BYTES = 64 * 1024;
export const FILE_TRANSFER_STALL_SECONDS = 60;
export const LEASE_INTERVAL_SECONDS = 10;
export const LEASE_CONTINUITY_SECONDS = 25;
export const MAX_MAILBOX_POLL_COMMANDS = 32;
export const MAX_MAILBOX_POLL_BYTES = 4 * 1024 * 1024;
export const STEER_DELIVERY_LIMIT_SECONDS = 10;
export const MACHINE_UPDATE_SCHEMA_VERSION = 1;
export const MAX_MAC_RUNTIME_ARCHIVE_BYTES = 2 * 1024 ** 3;
export const MAX_MAC_RUNTIME_EXPANDED_BYTES = 4 * 1024 ** 3;
export const MAX_MAC_RUNTIME_MANIFEST_BYTES = 16 * 1024;
export const MAX_MACHINE_UPDATE_DETAIL_CHARACTERS = 500;
export const MAC_RUNTIME_ARCHIVE_NAME = 'panels-mac-runtime.tar.gz';
export const MAC_RUNTIME_MANIFEST_NAME = 'mac-runtime.json';
