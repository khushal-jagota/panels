/** The apps wait 25 s for the model list. The server answers this long after the request arrived. */
export const BACKEND_READ_ANSWER_LIMIT_SECONDS = 20;
/** One card's version, identity and models together. It ends before the server stops its wait. */
export const CARD_READ_LIMIT_SECONDS = 18;
export const REGISTRY_LOOKUP_TIMEOUT_SECONDS = 4;
export const UPDATE_COMMAND_TIMEOUT_SECONDS = 600;
export const UPDATE_OUTPUT_TAIL_MAXIMUM_CHARACTERS = 10_000;
export const MACHINE_CATALOG_BACKSTOP_SECONDS = 12 * 60 * 60;
