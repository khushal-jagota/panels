export const DARWIN_HOME_COMMAND_SECONDS = 120;
export const DARWIN_HOME_OBSERVATION_SECONDS = 10;
export const DARWIN_HOME_POLL_MILLISECONDS = 500;
// Each stall watchdog run changes its process twice, at start and at exit, 30 seconds apart.
// A stop pass takes under a second, so at most two passes can meet a change. Five leave margin.
export const DARWIN_HOME_STOP_CAPTURE_PASSES = 5;
