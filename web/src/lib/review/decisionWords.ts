import { TICKET_DELETED } from "./decision";
import type { DecisionCommand, ReturnedDecision, SavedDecision } from "./contracts";

// The words for decisions that wait, go or come back. The approved design owns them.

type Kind = DecisionCommand["decision"];
const NOUN: Record<Kind, string> = { approve: "approval", send_back: "note" };
export const MADE: Record<Kind, string> = { approve: "Approved", send_back: "Sent back" };
export const NOT_MADE: Record<Kind, string> = { approve: "Not approved", send_back: "Not sent back" };

const kindOf = (decision: SavedDecision) => decision.command.decision;
const all = (decisions: readonly SavedDecision[]) =>
  decisions.length === 1 ? `Your ${NOUN[kindOf(decisions[0])]}` : `${decisions.length} decisions`;

export const waitingLine = (decisions: readonly SavedDecision[]) =>
  `${all(decisions)} ${decisions.length === 1 ? "goes" : "go"} when you're back.`;
export const sendingLine = (decisions: readonly SavedDecision[]) =>
  `Sending ${decisions.length === 1 ? `your ${NOUN[kindOf(decisions[0])]}` : all(decisions)}…`;
export const wentThroughLine = (decisions: readonly SavedDecision[]) => `${all(decisions)} went through.`;
export const cameBackLine = (decisions: readonly SavedDecision[], back: number) =>
  `${decisions.length === back ? all(decisions) : `${back === 1 ? "One" : back} of ${all(decisions)}`} came back to you.`;

export const DECIDED_ALREADY = "The proposal was already decided.";
/** The sign for one that has no card in Review: no proposal waits, or the Ticket is deleted. */
export const settledLine = (decision: ReturnedDecision) => decision.reason.code === TICKET_DELETED
  ? `${NOT_MADE[kindOf(decision)]}. ${decision.reason.message}` : `${cameBackLine([decision], 1)} ${DECIDED_ALREADY}`;

/** Why a decision did not count, on the card of the proposal that waits now. */
export function returnedReason(decision: ReturnedDecision, proposalId: number): string {
  if (decision.command.proposal_id !== proposalId) return "A newer version came in. This is it.";
  return decision.reason.message;
}
