export const PAGE_WORDS = {
  /** A full copy of the page after so many steps, so that a read never runs through all of them. */
  steps_between_copies: 200,
  /** Pages that stay in memory between two saves. */
  pages_in_memory: 50,
  /** Two lines are one changed line if they share this part of their words. Otherwise one went and one came. */
  same_line_from: 0.5,
  /** So far ahead does a line that changed look for its new form. */
  lines_ahead: 20,
  /** A longer change goes in as one piece, because a comparison of each word with each word is slow. */
  most_comparisons: 4_000_000,
} as const;
