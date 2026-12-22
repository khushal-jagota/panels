/** Raise this floor when a server change breaks an older native build. */
// iPhone build 20 and older send decisions with the old proposal revision and read old proposal
// fields, so every Approve and Send back fails.
export const MINIMUM_SUPPORTED_BUILD = 21;

/** Increase only when a new iPhone build needs a home contract older releases lack. */
export const HOME_COMPATIBILITY_LEVEL = 2;
