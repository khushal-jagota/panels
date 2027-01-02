export const SUPPORTED_UPDATE_SCHEMA_FLOOR = 'video_upload_ledger';
export const UPDATE_ARTIFACT_RETENTION_DAYS = 30;
export const UPDATE_AVAILABILITY_REFRESH_SECONDS = 60;
// GitHub counts anonymous requests by the hour, so three new limits pass in this time.
export const UPDATE_CHECK_QUIET_SECONDS = 3 * 60 * 60;
export const UPDATE_SEND_DRAIN_SECONDS = 30;
/** The first wait after a failed download of the programs of the memory. Each next one is twice as long. */
export const MEMORY_PROGRAMS_FIRST_WAIT_SECONDS = 60;
export const MEMORY_PROGRAMS_LONGEST_WAIT_SECONDS = 60 * 60;
export const UPDATE_HEALTH_TIMEOUT_SECONDS = 300;
export const UPDATE_INSTALL_DEADLINE_SECONDS = 900;
// More than twice the measured backup rate (2.7 GB in about 60 s).
export const DATABASE_BACKUP_BYTES_PER_SECOND = 20_000_000;
export const DATABASE_BACKUP_FLOOR_SECONDS = 120;
export const INSTALLER_LAUNCH_TIMEOUT_SECONDS = 30;
/**
 * From the end of the launch to the claim of the installer. A Mac normally needs 0.3 seconds, and
 * two needed more than 5. Messages are refused during this time.
 */
export const INSTALLER_START_SECONDS = 60;
export const INSTALLER_OBSERVATION_SECONDS = 10;
export const STAGED_APP_PREFIX = '.app-next-';
export const ATTEMPT_FILE_NAME = 'update-attempt.json';
export const PROGRAM_CHECK_SECONDS = 4;
export const ATTEMPT_OBSERVER_SECONDS = 0.25;
export const UPDATE_CONFIRMATION_SECONDS = 24 * 60 * 60;
/** After an Update, this long for the computers that still update. Then the home keeps its folder. */
export const FOLDER_MOVE_WAIT_SECONDS = 5 * 60;
/** A home that does not answer in its new folder goes back after five minutes. */
export const FOLDER_MOVE_SECONDS = 10 * 60;
