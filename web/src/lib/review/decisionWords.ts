import { approvalWords } from "../../../../server/tickets/logic/status_presentation";
import { TICKET_DELETED } from "./decision";
import type { ReturnedDecision, SavedDecision } from "./contracts";

// The words for decisions that wait, go or come back. The approved design owns them. The words
// for an approval are the shared ones: one that names no next Reviewer ends the Ticket.

const approval = ({ command }: SavedDecision) => command.decision === "approve" ? approvalWords(!command.next_holder) : null;
const noun = (decision: SavedDecision) => approval(decision)?.noun.toLowerCase() ?? "note";
export const made = (decision: SavedDecision) => approval(decision)?.done ?? "Sent back";
export const notMade = (decision: SavedDecision) => `Not ${made(decision).toLowerCase()}`;
/** For a proposal that another Reviewer has. */
export const notApplied = (decision: ReturnedDecision) =>
  `${approval(decision)?.noun ?? "Send back"} did not apply: ${decision.reason.message}`;

const all = (decisions: readonly SavedDecision[]) =>
  decisions.length === 1 ? `Your ${noun(decisions[0])}` : `${decisions.length} decisions`;

export const waitingLine = (decisions: readonly SavedDecision[]) =>
  `${all(decisions)} ${decisions.length === 1 ? "goes" : "go"} when you're back.`;
/** The server moved, and this page never sends them. The new address does not have them. */
export const leftBehindLine = (decisions: readonly SavedDecision[]) =>
  `${all(decisions)} ${decisions.length === 1 ? "was" : "were"} not sent. Decide again there.`;
export const sendingLine = (decisions: readonly SavedDecision[]) =>
  `Sending ${decisions.length === 1 ? `your ${noun(decisions[0])}` : all(decisions)}…`;
export const wentThroughLine = (decisions: readonly SavedDecision[]) => `${all(decisions)} went through.`;
export const cameBackLine = (decisions: readonly SavedDecision[], back: number) =>
  `${decisions.length === back ? all(decisions) : `${back === 1 ? "One" : back} of ${all(decisions)}`} came back to you.`;

export const DECIDED_ALREADY = "The proposal was already decided.";
/** The sign for one that has no card in Review: no proposal waits, or the Ticket is deleted. */
export const settledLine = (decision: ReturnedDecision) => decision.reason.code === TICKET_DELETED
  ? `${notMade(decision)}. ${decision.reason.message}` : `${cameBackLine([decision], 1)} ${DECIDED_ALREADY}`;

/** Why a decision did not count, on the card of the proposal that waits now. */
export function returnedReason(decision: ReturnedDecision, proposalId: number): string {
  if (decision.command.proposal_id !== proposalId) return "A newer version came in. This is it.";
  return decision.reason.message;
}
