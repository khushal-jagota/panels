import { NO_FURTHER_REVIEW } from "../../../server/shared/identity.ts";
import { stageLabelFor, type Lifecycle } from "./lifecycle";

export function ceilingLabelFor(lifecycle: Lifecycle | null, ceiling: string | null): string {
  if (ceiling === null) return "Choose review stage";
  if (ceiling === "done") return NO_FURTHER_REVIEW;
  return stageLabelFor(lifecycle,ceiling);
}
