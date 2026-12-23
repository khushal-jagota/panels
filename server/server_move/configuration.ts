export const SERVER_MOVE_PROBE_INTERVAL_SECONDS = 3;
export const SERVER_MOVE_PROBE_TIMEOUT_SECONDS = 10;
export const SERVER_MOVE_DRAIN_SECONDS = 60;
/** How often the old server checks its two limits: the silence of the target and the pause. */
export const SERVER_MOVE_LIMIT_CHECK_SECONDS = 1;
/**
 * Before the pause, the run ends when the target asks for nothing and takes no byte for this long.
 * It is longer than any local step of the target, such as the unpacking of the package.
 */
export const SERVER_MOVE_SILENCE_LIMIT_SECONDS = 900;
/** One check counts at most this much silence, so a home that slept does not count its sleep. */
export const SERVER_MOVE_AWAKE_STEP_SECONDS = 10;
export const SERVER_MOVE_PACKAGE_DOWNLOAD_SECONDS = 1800;
export const SERVER_MOVE_RELEASE_REQUEST_SECONDS = 30;
export const SERVER_MOVE_MAX_REQUEST_BYTES = 64 * 1024;
export const SERVER_MOVE_MAX_MANIFEST_BYTES = 1024 * 1024;
export const SERVER_MOVE_KEPT_PROBE_JOBS = 8;
