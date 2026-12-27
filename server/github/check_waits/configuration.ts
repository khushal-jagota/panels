/** Then the agent hears what still runs. Without it, a check that hangs lets it sleep for ever. */
export const LONGEST_WAIT_SECONDS = 2 * 60 * 60;
/** GitHub can show the old state for some seconds after a push, and a look can follow at once. */
export const SECONDS_BETWEEN_TWO_LOOKS = 30;
/** GitHub answers about this many in time, also when each one has many checks. */
export const PULL_REQUESTS_IN_ONE_QUESTION = 25;
