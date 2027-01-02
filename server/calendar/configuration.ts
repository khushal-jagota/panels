/** The times and limits of the copy at home. */

/** How often the home looks if something is due. */
export const LOOK_MILLISECONDS = 1000;
export const ON_SCREEN_SECONDS = 15;
export const OTHERWISE_SECONDS = 5 * 60;
/** Birthdays and holidays change so seldom. */
export const SELDOM_SECONDS = 24 * 60 * 60;
/** An open calendar tells so each minute. It counts as closed after this time without a word. */
export const SCREEN_LASTS_SECONDS = 90;
/** The days around now that the first reading asks for before all others. */
export const NEAREST_DAYS = { before: 7, after: 35 } as const;
/** A service such as Outlook follows only dates near today. The home asks for others in such parts. */
export const DAYS_IN_ONE_QUESTION = 2 * 365;
/** Somebody can ask for "all from today on". The home asks the service for no more than these. */
export const FARTHEST_DAYS = 50 * 365;
/** Each write stops the home for a moment, so a long reading has many short ones. */
export const EVENTS_IN_ONE_WRITE = 25;
/** A short break of the connection is not worth a word on the screen. */
export const FAILING_SECONDS = 60;
export const LONGEST_WAIT_SECONDS = 5 * 60;
/** The home compares the days of each series with those of the service after this hour. */
export const COMPARE_HOUR = 3;
export const COMPARED_DAYS = { before: 31, after: 366 } as const;
/** Enough for a rule of 270 years with each day. A rule that fits no day must still end. */
export const MOST_RULE_STEPS = 100_000;
