import type { NotebookParts } from './notebook/index.ts';
import { thing_kinds } from './thing_kinds.ts';

/**
 * What other parts give to pages and lists. Each one hands it in here: People a field such as "last
 * contact", and the calendar the dates of its events. A reader thread asks them too, so they hold
 * nothing of the running home.
 */
export const notebook_parts: NotebookParts = {
  kinds: thing_kinds,
  given_fields: [],
  linked_dates: {},
  days_changed: () => {},
};
