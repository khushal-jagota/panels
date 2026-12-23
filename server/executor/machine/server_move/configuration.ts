export { ARCHIVE_MAX_COMPRESSED_BYTES as MAX_SERVER_MOVE_PACKAGE_BYTES } from '../../../environments/release/configuration.ts';

export const SERVER_MOVE_INSTRUCTION_POLL_SECONDS = 5;
export const SERVER_MOVE_RECOVERY_RETRY_SECONDS = 10;
export const SERVER_MOVE_SETTLE_MARGIN_SECONDS = 60;
export const SERVER_MOVE_REQUEST_SECONDS = 30;
export const SERVER_MOVE_PAUSE_REQUEST_SECONDS = 600;
export const SERVER_MOVE_REPORT_REQUEST_SECONDS = 60;
/** How many ports after a busy one the machine tries before it asks for any free port. */
export const FREE_PORT_SEARCH = 50;
/** It holds the unpacking, the 300 second wait for the new server and the cleanup of a failure. */
export const SERVER_MOVE_INSTALLER_SECONDS = 840;
export const MAX_SERVER_MOVE_REPLY_BYTES = 64 * 1024;
export const MAX_SERVER_MOVE_FILE_LIST_BYTES = 64 * 1024 * 1024;
export const MAX_SERVER_MOVE_INSTALLER_OUTPUT_BYTES = 64 * 1024;
export const MAX_SERVER_MOVE_REASON_CHARACTERS = 500;
export const SERVER_MOVE_WORK_DIRECTORY = 'server-move';
export const SERVER_MOVE_RUN_FILE = 'run.json';
export const SERVER_MOVE_PACKAGE_FILE = 'package.tar.gz';
export const SERVER_MOVE_DATA_DIRECTORY = 'data';
export const SERVER_MOVE_PAYLOAD_DIRECTORY = 'payload';
export const SERVER_MOVE_INSTALLER = 'server/installation/move_main.ts';
