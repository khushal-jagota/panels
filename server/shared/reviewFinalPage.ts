import type { ChartBlock, PageAction } from './pages.ts';

/** What a button on this page can always do: `<button data-panels="review-new">`. It only moves the
 *  User, so nothing is saved for it. Of these, the page must have the two with a label. */
export const REVIEW_PAGE_NAMES = {
  'review-new': 'Review new',
  'review-skipped': 'Review skipped',
  /** `value` is the ID of a Manager, or "chief". */
  'review-staff': null,
  'open-staff': null,
  /** `value` is the key of a card. */
  'open-card': null,
  /** The place of the message box. It is not a button. */
  message: null,
  /** The places of a chart and of its figure alone. Regular Staff draws over them. */
  chart: null,
  figure: null,
} as const;

/** A Manager in `to` gets the message or the Ticket. Without it, The Boss does. */
export type ReviewPageAction = PageAction & { readonly to?: string };

/** The final page of Review that The Boss made as HTML. */
export interface ReviewFinalPage {
  /** The address of the copy that the home keeps. */
  readonly file: string;
  /** Who can get a message from this page: "chief", IDs of Managers, or all active ones. */
  readonly message_to: 'all' | readonly string[];
  readonly actions: readonly ReviewPageAction[];
  /** A page that was saved before charts has none. */
  readonly charts?: readonly ChartBlock[];
}
