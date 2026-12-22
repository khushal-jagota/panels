/** Bounds and SDK contract of the ACP connection. */
export const ACP_SDK_VERSION = '2.6.0';
export const CHILD_OUTPUT_LINE_LIMIT_BYTES = 50 * 1024 * 1024;
export const STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS = 8192;
export const ANSWER_ON_THE_WIRE_TIMEOUT_SECONDS = 15;
export const AVAILABLE_COMMANDS_WAIT_TIMEOUT_SECONDS = 15;
export const CONTROL_REQUEST_TIMEOUT_SECONDS = 15;
/**
 * How many silence limits an open tool call holds a turn's silence clock for, counted from when
 * the agent was last heard. An agent can leave a tool call open for good and then hang.
 */
export const OPEN_TOOL_CALL_SILENCE_LIMITS = 8;
/**
 * How many distinct sessions' command snapshots a child keeps while a fresh session is still
 * unbound. The latest snapshot for each session id is held until session/new returns, so the
 * returned session's snapshot can publish. Beyond this many sessions, a further session's snapshot
 * is dropped. The buffer is bounded, and it is cleared on bind, failure, or shutdown.
 */
export const EARLY_COMMAND_UPDATE_SESSION_LIMIT = 8;
