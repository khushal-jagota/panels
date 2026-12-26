/** A press on the same button with the same answer in this time is the same press, also from another window. */
export const SAME_PRESS_SECONDS = 3;
/** A press that lost its answer can ask again for this long, and gets the first answer. A press
 *  that made a Ticket is in the database, so it has no limit. */
export const REPEATED_PRESS_SECONDS = 600;
/** Where the answer of the User stands in the texts of an action. */
export const ANSWER = '{answer}';
