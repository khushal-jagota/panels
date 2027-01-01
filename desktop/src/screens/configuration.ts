export const SCREENS_HOST = 'app';
export const SCREEN_CHECK_INTERVAL_MS = 15_000;
export const SCREEN_REQUEST_TIMEOUT_MS = 10_000;
export const SCREEN_START_TIMEOUT_MS = 15_000;
/** A slow start: 5 seconds to compare the home, 10 for its answer and 15 for the page, the limits of these steps. */
export const FIRST_PAGE_LIMIT_MS = 30_000;
export const WORKSPACE_STABLE_MS = 60_000;
export const MAX_SCREEN_LOG_BYTES = 64 * 1024;
export const SCREEN_READY_POLL_MS = 100;
export const MAX_SCREEN_BYTES = 64 * 1024 * 1024;
export const MAX_SCREEN_FILES = 4096;

/** From this level, a home and its screens know the names that this app uses. */
export const MINIMUM_HOME_LEVEL = 3;
/** In the page. */
export const SCREENS_READY = `document.documentElement.dataset.regularStaffReady === 'true'`;
