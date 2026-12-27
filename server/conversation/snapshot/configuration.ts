/** The apps wait 25 s for the model list. The server answers this long after the request arrived. */
export const BACKEND_READ_ANSWER_LIMIT_SECONDS = 20;
/**
 * One card's version, identity and models together, when an app waits for the model list. The machine can
 * finish after the app gets a loading message. Updates and sign-in read a card with the step limits alone.
 */
export const APP_CARD_READ_LIMIT_SECONDS = 55;
export const MODEL_LIST_WAIT_SECONDS = 18;
export const VERSION_PROBE_TIMEOUT_SECONDS = 20;
export const IDENTITY_PROBE_TIMEOUT_SECONDS = 30;
export const MODEL_CATALOG_PROBE_TIMEOUT_SECONDS = 30;
/** A model list waits this long for its reasoning levels, and then the names go first. */
export const MODEL_NAMES_WAIT_SECONDS = 0.5;
/** One model that does not answer must not use the time of the others. */
export const MODEL_LEVEL_TIMEOUT_SECONDS = 2;
/** The end of a card read that stays free to stop the agent: its TERM and KILL waits. */
export const MODEL_READ_CLEANUP_SECONDS = 4;
export const REGISTRY_LOOKUP_TIMEOUT_SECONDS = 4;
export const UPDATE_COMMAND_TIMEOUT_SECONDS = 600;
export const UPDATE_OUTPUT_TAIL_MAXIMUM_CHARACTERS = 10_000;
export const MACHINE_CATALOG_BACKSTOP_SECONDS = 12 * 60 * 60;
