import { stageLabelFor, type Lifecycle } from "./lifecycle";

export function ceilingLabelFor(lifecycle: Lifecycle | null, ceiling: string | null): string {
  if (ceiling === null) return "Choose review stage";
  if (ceiling === "done") return "No further review";
  return stageLabelFor(lifecycle,ceiling);
}
