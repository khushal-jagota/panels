import type { ScriptLimits } from '../script_runner/index.ts';

export const SHORTEST_TIMER_SECONDS = 60;
export const SCRIPT_TEXT_BYTES = 64 * 1024;
export const MEMORY_BYTES = 256 * 1024;
export const NOTE_CHARACTERS = 4000;
export const FAULT_CHARACTERS = 500;
/** A fault that the agent cannot fix by itself is often gone at the next look. */
export const LOOKS_BEFORE_NOTICE = 3;
export const ONCE_ATTEMPTS = 3;
export const ONCE_RETRY_SECONDS = 300;
/** A service that asks for a pause without a time gets this one. */
export const PAUSE_SECONDS = 60;
export const LONGEST_PAUSE_SECONDS = 24 * 60 * 60;
export const CONCURRENT_LOOKS = 4;
export const POLL_MILLISECONDS = 5000;
export const LOOK_LIMITS: ScriptLimits = {
  wall_seconds: 120,
  output_bytes: 4 * 1024 * 1024,
  response_bytes: 32 * 1024 * 1024,
  heap_megabytes: 128,
};
