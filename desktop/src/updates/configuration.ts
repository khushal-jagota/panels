import { APP_SCHEME } from '../app_address';

export const DESKTOP_UPDATE_HOST = 'update';
export const DESKTOP_UPDATE_URL = `${APP_SCHEME}://${DESKTOP_UPDATE_HOST}/`;
export const UPDATE_OPEN_MS = 8_000;
// Leave time for the server offer and Mac warning to paint before workspace recovery.
export const MAC_OFFER_MS = UPDATE_OPEN_MS - 2_000;
export const UPDATE_PAGE_READY_MS = 2_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const NO_WINDOW_DELAY_MS = 10 * 60 * 1000;
export const BLOCKED_RETRY_MS = 10 * 60 * 1000;
export const WAITING_CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** How long a quit waits for the last check and its download. */
export const QUIT_CHECK_LIMIT_MS = 15_000;
export const RUN_POLL_MS = 2_000;
export const UPDATE_WAIT_MS = 5 * 60 * 1000;
// A press can outlive a lost reply, but never authorizes an indefinite install.
export const CONFIRMATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
