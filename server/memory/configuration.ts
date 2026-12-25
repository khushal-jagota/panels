export const MEMORY_FOLDER = 'memory';
/** The backup, a restore and a move of the home use only this folder of the memory. */
export const MEMORY_COPY = `${MEMORY_FOLDER}/copy`;
export const DATABASE_NAME = 'gbrain';
export const DATABASE_USER = 'gbrain';
/** The next Ticket files the notes here. The themes step of GBrain reads this folder. */
export const NOTES_FOLDER = 'sources/notes';
export const NIGHT_BEGINS_HOUR = 1;
export const NIGHT_ENDS_HOUR = 5;
export const NIGHT_CHECK_SECONDS = 60;
export const COMMAND_LIMIT_SECONDS = 600;
export const START_LIMIT_SECONDS = 60;
export const RESTART_WAITS_SECONDS = [1, 5, 30, 60] as const;
/** GBrain gives its own Claude call this long too. */
export const ANSWER_LIMIT_SECONDS = 600;
/** The job worker of GBrain takes up to 45 seconds to end its work. */
export const PROGRAMS_STOP_SECONDS = 50;
export const DATABASE_FILES_STOP_SECONDS = 8;
export const SEARCH_MODEL = 'voyage:voyage-4';
export const LOG_LIMIT_BYTES = 10 * 1024 * 1024;
