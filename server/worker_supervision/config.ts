/** Portable priorities and absolute-operation budgets, in seconds. */
/** Backend output uses ordinary account permissions, apart from private machine state. */
export const WORKER_FILE_MASK = 0o022;
export const NICE = 10;
export const STOP_SECONDS = 10;
export const TERM_SECONDS = 5;
/** After an accepted kill, a stop looks this long for the end. Later cleanup proves the rest. */
export const KILL_PROOF_SECONDS = 1;
/** A stop without an accepted kill repeats soon, then ever slower up to the ordinary repeat. */
export const UNSENT_KILL_REPEAT_SECONDS = 5;
export const CLEANUP_REPEAT_SECONDS = 60;
/** A finished record stays this long, so that a person can look at a recent end. */
export const FINISHED_RECORD_SECONDS = 7 * 24 * 60 * 60;
export const NATIVE_STOP_SECONDS = 4;
export const INSPECTION_SECONDS = 2;
export const START_SECONDS = 5;
export const OBSERVATION_SECONDS = 2;
export const OBSERVATION_ERROR_LOG_SECONDS = 60;
export const STOP_OBSERVATION_BATCH_SECONDS = 0.05;
/** The folder in the account home that holds every Worker scratch folder. */
export const SCRATCH_ROOT_NAME = '.pw';
export const RECORD_ROOT_ENV = 'PLAN_WORKER_PROCESS_ROOT';
/** The environment entry that points a launch at the canonical Worker process root. */
export function worker_process_root_environment(
  root: string,
): readonly [typeof RECORD_ROOT_ENV, string] {
  return [RECORD_ROOT_ENV, root];
}
