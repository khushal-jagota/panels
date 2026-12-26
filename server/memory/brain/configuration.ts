export const DATABASE_NAME = 'gbrain';
export const DATABASE_USER = 'gbrain';
/** The notes of finished work. The themes step of GBrain reads this folder. */
export const NOTES_FOLDER = 'sources/notes';
export const START_LIMIT_SECONDS = 60;
/**
 * Measured on servers with 3 and 4 GB: the first start takes 1.3 GB for a moment, and a later one
 * 0.4 GB, or 0.7 GB with the first saves. With less, Linux gets so slow that the home answers nobody.
 */
export const FIRST_START_BYTES = 1_500_000_000;
export const LATER_START_BYTES = 1_000_000_000;
export const RESTART_WAITS_SECONDS = [1, 5, 30, 60] as const;
/** The job worker of GBrain takes up to 45 seconds to end its work. */
export const PROGRAMS_STOP_SECONDS = 50;
export const DATABASE_FILES_STOP_SECONDS = 8;
/** After a sudden stop, GBrain leaves cut-off work alone for two minutes. */
export const COPY_LIMIT_SECONDS = 180;
export const COPY_RETRY_WAIT_SECONDS = 0.5;
export const COPY_LOCK_LIMIT_SECONDS = 2 * COPY_LIMIT_SECONDS;
export const LOG_LIMIT_BYTES = 10 * 1024 * 1024;
