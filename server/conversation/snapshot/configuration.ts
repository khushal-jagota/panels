/** The apps wait 25 s for the model list. The server answers this long after the request arrived. */
export const BACKEND_READ_ANSWER_LIMIT_SECONDS = 20;
/**
 * One card's version, identity and models together, when an app waits for the model list. It ends
 * before the server stops its wait. Updates and sign-in read a card with the step limits alone.
 */
export const APP_CARD_READ_LIMIT_SECONDS = 18;
export const VERSION_PROBE_TIMEOUT_SECONDS = 20;
export const IDENTITY_PROBE_TIMEOUT_SECONDS = 30;
export const MODEL_CATALOG_PROBE_TIMEOUT_SECONDS = 30;
export const REGISTRY_LOOKUP_TIMEOUT_SECONDS = 4;
export const UPDATE_COMMAND_TIMEOUT_SECONDS = 600;
export const UPDATE_OUTPUT_TAIL_MAXIMUM_CHARACTERS = 10_000;
export const MACHINE_CATALOG_BACKSTOP_SECONDS = 12 * 60 * 60;
