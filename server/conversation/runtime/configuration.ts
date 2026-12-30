export { WRITE_LOCK_RETRY_MILLISECONDS } from '../../shared/conversation.ts';
export const MODEL_THINKING_PULSE_INTERVAL_SECONDS = 0.25;
export const ROLE_TEXT_PROMPT_SEPARATOR = '\n\n';
export const AUTOMATIC_COMPACTION_AFTER_SECONDS = 50 * 60;
export const AUTOMATIC_COMPACTION_BEFORE_SECONDS = 60 * 60;
export const AUTOMATIC_COMPACTION_MINIMUM_INPUT_TOKENS = 30_000;
export const AUTOMATIC_COMPACTION_PROMPT = '/compact';
export const AUTOMATIC_COMPACTION_SENDER_LABEL = 'Regular Staff';
export const IDLE_CHILD_STOP_AFTER_SECONDS = 30 * 60;
export const IDLE_CHILD_SWEEP_INTERVAL_SECONDS = 5 * 60;
export const LOST_BACKGROUND_TASK_SENDER_LABEL = 'Regular Staff';
export const REGULAR_STAFF_NOTICE_SENDER_LABEL = 'Regular Staff';
export const BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN = new Set(['completed', 'failed', 'ambient']);
export const STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS = 2048;

export const DEPLOY_RECOVERY_FIRST_RETRY_SECONDS = 1;
export const DEPLOY_RECOVERY_MAX_RETRY_SECONDS = 60;

export const CANCELLED_TURN_ENDING_TIMEOUT_SECONDS = 15;

// Yield the writer between batches. A single oversized event still makes progress.
export const FACT_REBUILD_EVENTS = 128;
export const FACT_REBUILD_BYTES = 512 * 1024;
export const COMMAND_COMPACTION_START_DELAY_MS = 10 * 60 * 1000;
export const COMMAND_BATCH_ITEMS = 64;
export const COMMAND_BATCH_BYTES = 32 * 1024;
export const COMMAND_BATCH_PAUSE_MS = 5;
export const FACT_REBUILD_FIRST_RETRY_MS = 1000;
export const FACT_REBUILD_MAX_RETRY_MS = 60_000;
