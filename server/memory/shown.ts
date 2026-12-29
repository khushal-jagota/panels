/**
 * Self-improving staff is finished but hidden. To show it to everyone, set this to `true`. The server
 * then makes the memory, and each screen reads the answer from `/api/meta`.
 *
 * Do not set this to `true` yet. Some repairs must be in and proved first. The Manager
 * "Self-improving Regular Staff" keeps the list and says when it is done.
 */
const SHOWN_TO_EVERYONE = false;

/** A test home shows it with `PLAN_SHOW_SELF_IMPROVING_STAFF=1`. */
export const self_improving_staff_is_shown = (): boolean =>
  SHOWN_TO_EVERYONE || process.env.PLAN_SHOW_SELF_IMPROVING_STAFF === '1';
