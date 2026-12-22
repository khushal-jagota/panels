import { stageLabelFor, type Lifecycle } from "./lifecycle";

/** Saved permission remains legible even when it is below the offered choice floor. */
export function ceilingLabelFor(lifecycle: Lifecycle | null, ceiling: string | null): string {
  if (ceiling === null) return "Choose review stage";
  if (ceiling === "done") return "No further review";
  return stageLabelFor(lifecycle,ceiling);
}
