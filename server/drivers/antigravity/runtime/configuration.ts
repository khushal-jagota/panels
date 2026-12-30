export const ANTIGRAVITY_SKIP_PERMISSIONS = true;

/**
 * This must stay agy's default app data directory, because Regular Staff shares the CLI's own login
 * there.
 */
export const AGY_APP_DATA_DIRECTORY_NAME = 'antigravity-cli';
export const AGY_LOG_DIRECTORY_NAME = 'log';
/** agy can hang without an error, so a turn that hears nothing for this long fails. */
export const PROMPT_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
/**
 * agy sends no end for a run it starts itself. Recorded in 1.5.30: at most 4 s quiet mid-run,
 * timer fires 27 s apart.
 */
export const AGENT_TURN_QUIET_END_MS = 10 * 1000;
export const ERROR_STEP_PAYLOAD_READ_LIMIT_BYTES = 16_384;
export const SESSION_DATABASE_BUSY_TIMEOUT_MS = 100;
