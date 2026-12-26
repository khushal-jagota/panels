import type { TicketDetail } from "../types";
import { advanceTargetFor, finalApprovalFor, stageNameFor, type Lifecycle } from "../lifecycle";

/** What the Ticket does after this message, from its real next steps. `held` is a message that has not gone out. */
export function afterSend(lifecycle: Lifecycle, stage: string, reviewers: TicketDetail["stage_reviewers"], held: boolean): string {
  const name = (id: string) => `“${stageNameFor(lifecycle, id)}”`;
  const next = advanceTargetFor(lifecycle, stage, "");
  if (!next || finalApprovalFor(lifecycle, stage)) return held ? "This task is not done before this goes out." : "After Send, this task is done.";
  if (held) return `${name(next)} starts only after this goes out.`;
  const ahead = lifecycle.stageOrder.slice(lifecycle.stageOrder.indexOf(next)).filter((id) => !lifecycle.stageIsTerminal[id]);
  const review = ahead.find((id) => reviewers?.[id]?.kind === "owner");
  if (review === next) return `After Send, the next step is ${name(next)}. It comes to you for review.`;
  return `After Send, the next step is ${name(next)}. ${review ? `Your next review is ${name(review)}.` : "You have no review after this one."}`;
}
