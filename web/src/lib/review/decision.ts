import { isReviewerKind } from "../../../../server/shared/identity.ts";
import { releaseSubmittedFiles, uploadFileKeys } from "../outbox/files";
import { fetchJson, PlannerFetchError } from "../api";
import { CountedOutbox, type Outcome } from "../outbox/countedOutbox";
import { readReviewDraft } from "./messages";
import type { SentMessagePiece } from "../conversation/wire";
import type { TicketDetail } from "../types";
import type { DecisionCommand, DecisionReceipt, ReturnedDecision, SavedDecision } from "./contracts";

// What is special to a decision: its command, its receipt and its files. The outbox saves it, sends
// it, and gives it back if it did not count. A screen saves a decision, undoes it and reads the lists
// below. No screen sends.

export type ReviewDecisionBody = Omit<DecisionCommand, "decision" | "field">;
export type ReviewDecision = { action: DecisionCommand["decision"]; body: ReviewDecisionBody };

/** With no answer after this long, the card moves on and the decision waits. */
export const DECISION_ANSWER_MS = 400;

export function decisionIdentity(ticketId: string, proposalId: number): string {
  return JSON.stringify([ticketId, proposalId]);
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validCommand(value: unknown): value is DecisionCommand {
  if (!isObject(value) || !["approve", "send_back"].includes(String(value.decision))
    || typeof value.field !== "string" || !value.field.trim()
    || !Number.isInteger(value.proposal_id) || Number(value.proposal_id) <= 0) return false;
  const allowed = ["decision", "field", "proposal_id", "message",
    ...(value.decision === "approve" ? ["next_ceiling", "next_holder", "expected_stage_reviewers"] : [])];
  if (Object.keys(value).some(key => !allowed.includes(key))) return false;
  for (const key of ["message", "next_ceiling"]) {
    if (key in value && value[key] !== null && typeof value[key] !== "string") return false;
  }
  if ("expected_stage_reviewers" in value && (!isObject(value.expected_stage_reviewers)
    || Object.values(value.expected_stage_reviewers).some(p=>p!==null && !validHolder(p)))) return false;
  return !("next_holder" in value) || value.next_holder === null || validHolder(value.next_holder);
}
function validHolder(value: unknown): boolean {
  return isObject(value) && isReviewerKind(value.kind) && typeof value.id === "string";
}
function parseSaved(raw: string, identity: string): SavedDecision {
  const value: unknown = JSON.parse(raw);
  if (!isObject(value) || value.version !== 1 || typeof value.ticketId !== "string"
    || typeof value.operationId !== "string" || !value.operationId || !validCommand(value.command)
    || decisionIdentity(value.ticketId, value.command.proposal_id) !== identity
    || !(value.attachmentCount === undefined || (Number.isInteger(value.attachmentCount) && Number(value.attachmentCount) > 0))) throw new Error("unreadable");
  return value as unknown as SavedDecision;
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => isObject(child)
    ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child);
}
/** The pictures and files of a decision that waits or came back. */
export async function decisionAttachments(saved: SavedDecision): Promise<SentMessagePiece[]> {
  if (saved.attachments || !saved.attachmentCount) return saved.attachments ?? [];
  // From an older version. It clears with the tab.
  return (await readReviewDraft(`decision:${identityOf(saved)}`)) as SentMessagePiece[];
}
export function identityOf(saved: SavedDecision): string { return decisionIdentity(saved.ticketId, saved.command.proposal_id); }
export function validateDecisionResponse(value: unknown, saved: SavedDecision, allowMissing: boolean): DecisionReceipt | null {
  const invalid = () => new Error("The decision result is unconfirmed.");
  if (!isObject(value) || value.receipt_contract !== 1) throw invalid();
  if (value.receipt === null && allowMissing) return null;
  const receipt = value.receipt;
  if (!isObject(receipt) || receipt.operation_id !== saved.operationId || receipt.ticket_id !== saved.ticketId
    || receipt.decision !== saved.command.decision || receipt.field !== saved.command.field
    || receipt.proposal_id !== saved.command.proposal_id
    || !Number.isInteger(receipt.created_at)) throw invalid();
  if (receipt.outcome === "applied") {
    const transition = receipt.transition;
    if (!isObject(transition) || receipt.error !== null || typeof transition.stage !== "string"
      || typeof transition.ceiling !== "string" || !validHolder(transition.ceiling_holder)
      || typeof transition.ticket_status !== "string" || !Number.isInteger(transition.proposal_id)) throw invalid();
  } else if (receipt.outcome === "refused") {
    if (receipt.transition !== null || !isObject(receipt.error)
      || typeof receipt.error.code !== "string" || typeof receipt.error.message !== "string"
      || !isObject(receipt.error.detail)) throw invalid();
  } else throw invalid();
  return receipt as DecisionReceipt;
}
const FILES_MISSING = { code: "files_missing", message: "The files are no longer on this device. Attach them again." };
async function commandToSend(saved: SavedDecision): Promise<DecisionCommand> {
  if (!saved.attachmentCount) return saved.command;
  const attachments = await decisionAttachments(saved);
  if (attachments.length !== saved.attachmentCount) throw new PlannerFetchError(FILES_MISSING.message, FILES_MISSING.code, { status: 400, isPlannerError: true });
  if (attachments.some(piece => "data" in piece)) throw new PlannerFetchError("Open the saved note to upload its files.", "old_attachment", { status: 422, isPlannerError: true });
  return { ...saved.command, attachments };
}
/** The code for a decision on a Ticket that the server does not have any more. */
export const TICKET_DELETED = "ticket_deleted";
const DELETED = { code: TICKET_DELETED, message: "The task was deleted." };
const saysDeleted = (error: unknown) => error instanceof PlannerFetchError && error.isPlannerError && error.status === 404;

export const decisions = new CountedOutbox<SavedDecision>({
  prefix: "panels:outbox:decisions:",
  returnedPrefix: "panels:outbox:decisions-returned:",
  older: { prefix: "panels:decision-operation:v1:", returnedPrefix: "panels:decision-returned:v1:" },
  // The name that older builds lock too.
  lockPrefix: "panels:decision-operation:v1:",
  read: parseSaved,
  same: (held, next) => canonical(held.command) === canonical(next.command) && held.attachmentCount === next.attachmentCount,
  says: {
    alreadyWaits: "A decision on this proposal already waits to go.",
    noStorage: "The previous decision cannot be recovered safely. Browser storage must be available before a decision.",
    noLocks: "This browser cannot safely coordinate decisions across tabs.",
  },
  answerMs: DECISION_ANSWER_MS,
  /** The receipt first, then the same command under the same operation ID. */
  async exchange(saved, limits) {
    const path = `/api/tickets/${encodeURIComponent(saved.ticketId)}/decision-operations/${encodeURIComponent(saved.operationId)}`;
    const options = { cache: "no-store", ...limits } as const;
    const receipt = validateDecisionResponse(await fetchJson(path, options), saved, true)
      ?? validateDecisionResponse(await fetchJson(path, { ...options, method: "POST", body: await commandToSend(saved) }), saved, false)!;
    if (receipt.outcome === "refused") return receipt.error;
    if (saved.fileKeys) releaseSubmittedFiles(Object.values(saved.fileKeys), { decision: saved.operationId });
    return null;
  },
  reason: error => saysDeleted(error) ? DELETED : null,
});
export const waitingDecisions = decisions.waiting;
export const returnedDecisions = decisions.returned;
export const decisionCounted = (operationId: string): boolean => decisions.counted(operationId);
export const startDecisionSending = (): (() => void) => decisions.start();
/** Take back a decision that no send started for. Null when it is too late: the decision goes. */
export const undoReviewDecision = (identity: string): Promise<SavedDecision | null> => decisions.undo(identity);

/** Forget returned decisions: the owner decided again, opened them, or closed the sign that told of them. */
export function forgetReturnedDecisions(gone: (decision: ReturnedDecision) => boolean): void {
  decisions.forget(gone);
}
/** What the server says of the Ticket of a returned decision. Null when it gives no answer. */
export async function returnedTicket(decision: ReturnedDecision): Promise<"waits" | "settled" | "deleted" | null> {
  try {
    const { pending_proposal } = await fetchJson<TicketDetail>(`/api/tickets?id=${encodeURIComponent(decision.ticketId)}&detail=full`);
    return pending_proposal ? "waits" : "settled";
  } catch (error) {
    if (!saysDeleted(error)) return null;
    decisions.explain(identityOf(decision), DELETED);
    return "deleted";
  }
}

const decidedHere = new Set<string>();
/** Decided in this window, and not back. A decision of another window comes in through the shared outbox too. */
export const isDecidedHere = (identity: string): boolean => decidedHere.has(identity);

/** Save a decision, then send it. It throws only if the decision was not saved. */
export async function submitReviewDecision(ticketId: string, field: string, decision: ReviewDecision, noteAlone?: string): Promise<Outcome> {
  const { attachments = [], ...body } = decision.body;
  const command = JSON.parse(JSON.stringify({ decision: decision.action, field, ...body })) as SavedDecision["command"];
  const identity = decisionIdentity(ticketId, command.proposal_id);
  const uploads = attachments.flatMap(piece => "upload_id" in piece ? [piece.upload_id] : []);
  const fileKeys = uploads.length ? uploadFileKeys(new Set(uploads)) : undefined;
  decidedHere.add(identity);
  // The new decision replaces an earlier one that came back.
  const submitted = decisions.submit(identity, { version: 1, ticketId, operationId: crypto.randomUUID(), command,
    ...(noteAlone === undefined ? {} : { noteAlone }),
    ...(attachments.length ? { attachmentCount: attachments.length, attachments, fileKeys } : {}) },
    () => forgetReturnedDecisions(entry => entry.ticketId === ticketId));
  try {
    const outcome = await submitted;
    if (outcome === "came_back") decidedHere.delete(identity);
    return outcome;
  } catch (problem) {
    decidedHere.delete(identity);
    throw problem;
  }
}
