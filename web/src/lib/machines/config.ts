// A Mac update reports its phases without a change signal, so its readers must poll.
export const MACHINE_HEALTH_POLL_MS = 5000;

// The browser change signal can be held while the server pauses, so an active move polls its read.
export const MACHINE_REMOVAL_POLL_MS = 2_000;
export const SERVER_MOVE_POLL_MS = 3000;
export const SERVER_MOVE_DEFAULT_PORT = 8767;

export const WORK_MOVE_POLL_MS = 1000;

export const WORK_MOVE_TICK_MS = 100;
export const WORK_MOVE_SETTLE_MS = 4000;
