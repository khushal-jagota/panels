import { stageLabelFor, type Lifecycle } from "./lifecycle";

/** The screen words for a Ticket with no review left. Agents read `NO_FURTHER_REVIEW`. */
export const NO_MORE_REVIEWS = "No more reviews";

export function ceilingLabelFor(lifecycle: Lifecycle | null, ceiling: string | null): string {
  if (ceiling === null) return "Choose review stage";
  if (ceiling === "done") return NO_MORE_REVIEWS;
  return stageLabelFor(lifecycle,ceiling);
}
