import { get, writable, type Readable, type Writable } from "svelte/store";
import { fetchJson, PlannerFetchError } from "../api";
import { isRemovedHere } from "../deviceRemoval";
import { connectionStatus } from "../liveSocket";
import { refreshScreen } from "../resourceVersions/refresh";
import { readReviewDraft } from "./messages";
import { afterFailure, retryDelay } from "./sendFailure";
import type { SentMessagePiece } from "../conversation/wire";
import type { TicketDetail } from "../types";
import type { DecisionCommand, DecisionReceipt, ReturnedDecision, SavedDecision } from "./contracts";

// The one owner of decisions. It saves each one on this device before anything else, sends it,
// waits, and gives it back if it did not count. A screen saves a decision, undoes it and reads
// the two lists below. No screen sends.
//
// A send starts only while the live connection is ready: on the press, when the connection
// returns, when the app opens, and after a wait. Each send asks for the receipt first and then
// posts the same bytes under the same operation ID, so a decision counts once.

export type ReviewDecisionBody = Omit<DecisionCommand, "decision" | "field">;
export type ReviewDecision = { action: DecisionCommand["decision"]; body: ReviewDecisionBody };
export type DecisionOutcome = "went_through" | "came_back" | "waiting";

const waitingPrefix = "panels:decision-operation:v1:";
// An older version sends all that it finds under the first key. It does not read this one.
const returnedPrefix = "panels:decision-returned:v1:";
const requestLimitMs = 15_000;
/** With no answer after this long, the card moves on and the decision waits. */
export const DECISION_ANSWER_MS = 400;

const waiting = writable<SavedDecision[]>([]);
const returned = writable<ReturnedDecision[]>([]);
/** Pressed just now. No screen says that it waits until the card had its answer and moved on. */
const answering = new Set<string>();
/** The ones that this page saw count. An entry that is gone proves nothing: another window can take it. */
const counted = new Set<string>();
/** Settled, until the screens show what the server made of it. */
const settling = new Map<string, SavedDecision>();
/** The decisions that wait for the server. Each one leaves the list once the screens caught up. */
export const waitingDecisions: Readable<SavedDecision[]> = { subscribe: waiting.subscribe };
/** The decisions that did not count, with the reason. */
export const returnedDecisions: Readable<ReturnedDecision[]> = { subscribe: returned.subscribe };

export function decisionIdentity(ticketId: string, proposalId: number): string {
  return JSON.stringify([ticketId, proposalId]);
}
function storageKey(identity: string): string { return `${waitingPrefix}${identity}`; }
function storageError(): Error {
  return new Error("The previous decision cannot be recovered safely. Browser storage must be available before a decision.");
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
  return isObject(value) && ["owner", "chief", "manager"].includes(String(value.kind)) && typeof value.id === "string";
}
function parseSaved(raw: string, identity: string): SavedDecision {
  const value: unknown = JSON.parse(raw);
  if (!isObject(value) || value.version !== 1 || typeof value.ticketId !== "string"
    || typeof value.operationId !== "string" || !value.operationId || !validCommand(value.command)
    || decisionIdentity(value.ticketId, value.command.proposal_id) !== identity
    || !(value.attachmentCount === undefined || (Number.isInteger(value.attachmentCount) && Number(value.attachmentCount) > 0))) throw storageError();
  return value as SavedDecision;
}
function recall(identity: string): SavedDecision | null {
  try {
    const raw = window.localStorage.getItem(storageKey(identity));
    return raw === null ? null : parseSaved(raw, identity);
  } catch { throw storageError(); }
}
/** Every entry under a key prefix. One that cannot be read stays where it is and stops no other. */
function readAll<T extends SavedDecision>(prefix: string): T[] {
  const found: T[] = [];
  try {
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      try { found.push(parseSaved(window.localStorage.getItem(key)!, key.slice(prefix.length)) as T); } catch { /* unreadable */ }
    }
  } catch { /* Storage is blocked. */ }
  return found;
}
function publish(): void {
  const saved = readAll<SavedDecision>(waitingPrefix).filter(entry => !answering.has(identityOf(entry)));
  show(waiting, [...settling.values(), ...saved]);
  show(returned, readAll(returnedPrefix));
}
/** An ordinary decision changes neither list, so no screen draws anything for it. */
function show<T>(store: Writable<T[]>, next: T[]): void {
  if (JSON.stringify(get(store)) !== JSON.stringify(next)) store.set(next);
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => isObject(child)
    ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child);
}
/** The one write to storage. A browser that the owner removed erased it, and nothing comes back. */
function write(key: string, value: SavedDecision): void {
  if (isRemovedHere()) throw storageError();
  try { window.localStorage.setItem(key, JSON.stringify(value)); }
  catch { throw storageError(); }
}
function save(identity: string, value: SavedDecision): void { write(storageKey(identity), value); }
/** The pictures and files of a decision that waits or came back. */
export async function decisionAttachments(saved: SavedDecision): Promise<SentMessagePiece[]> {
  if (saved.attachments || !saved.attachmentCount) return saved.attachments ?? [];
  // From an older version. It clears with the tab.
  return (await readReviewDraft(`decision:${identityOf(saved)}`)) as SentMessagePiece[];
}
/** Forget returned decisions: the owner decided again, opened them, or closed the sign that told of them. */
export function forgetReturnedDecisions(gone: (decision: ReturnedDecision) => boolean): void {
  const leaving = readAll<ReturnedDecision>(returnedPrefix).filter(gone);
  if (!leaving.length) return;
  for (const entry of leaving) window.localStorage.removeItem(returnedPrefix + identityOf(entry));
  publish();
}
export function decisionCounted(operationId: string): boolean { return counted.has(operationId); }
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
async function locked<T>(identity: string, action: (held: boolean) => Promise<T>, ifAvailable = false): Promise<T> {
  // One lock per decision, for all tabs of this origin. Older versions use the same name.
  if (!navigator.locks) throw new Error("This browser cannot safely coordinate decisions across tabs.");
  return navigator.locks.request(storageKey(identity), { ifAvailable }, lock => action(lock !== null));
}

/** Set while the live connection is ready. Its signal ends the sends of a connection that dropped. */
let connection: { since: number; signal: AbortSignal } | null = null;
const attempts = new Map<string, Promise<DecisionOutcome>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Send what waits, now and each time the connection returns. The app calls this when it opens. */
export function startDecisionSending(): () => void {
  let link: AbortController | null = null;
  const drop = () => {
    link?.abort(); link = null; connection = null;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
  const fromOtherTab = (event: StorageEvent) => {
    if (event.key !== null && !event.key.startsWith(waitingPrefix) && !event.key.startsWith(returnedPrefix)) return;
    // The other tab's own card waits this long for the answer, so an ordinary press shows nothing here.
    setTimeout(publish, DECISION_ANSWER_MS);
    // It can also close in the middle of its send. This one then takes the lock and goes on.
    sendWaiting();
  };
  publish();
  window.addEventListener("storage", fromOtherTab);
  const stop = connectionStatus.subscribe(status => {
    if (status !== "connected") return drop();
    if (link) return;
    link = new AbortController();
    connection = { since: Date.now(), signal: link.signal };
    sendWaiting();
  });
  return () => { stop(); drop(); window.removeEventListener("storage", fromOtherTab); };
}
function sendWaiting(): void {
  if (connection) for (const saved of readAll(waitingPrefix)) void send(identityOf(saved));
}

function send(identity: string): Promise<DecisionOutcome> {
  if (!connection) return Promise.resolve("waiting");
  const running = attempts.get(identity);
  if (running) return running;
  const { since, signal } = connection;
  const attempt = locked(identity, () => sendLocked(identity, since, signal))
    .catch((): DecisionOutcome => {
      // Storage is full, so nothing was sent. It can have room again.
      if (!signal.aborted) sendAfter(identity, retryDelay(1));
      return "waiting";
    })
    .finally(() => {
      attempts.delete(identity);
      // The connection returned while the send of the old one was ending.
      if (signal.aborted && connection) void send(identity);
    });
  attempts.set(identity, attempt);
  return attempt;
}
async function sendLocked(identity: string, since: number, signal: AbortSignal): Promise<DecisionOutcome> {
  const saved = recall(identity);
  // Another tab settled it.
  if (!saved) return readAll(returnedPrefix).some(entry => identityOf(entry) === identity) ? "came_back" : "went_through";
  if (signal.aborted) return "waiting";
  const errors = saved.serverErrors ?? 0;
  // A failure before this connection says nothing about it. One after it, also in another tab, waits.
  if (saved.lastTryAt && saved.lastTryAt >= since) {
    if (saved.held) return "waiting";
    const left = saved.lastTryAt + retryDelay(errors) - Date.now();
    if (left > 0) { sendAfter(identity, left); return "waiting"; }
  }
  const trying = { ...saved, lastTryAt: Date.now(), held: false };
  save(identity, trying);
  publish();
  try {
    const receipt = await exchange(saved, signal);
    if (receipt.outcome === "refused") return await giveBack(identity, trying, receipt.error!);
  } catch (error) {
    const next = afterFailure(error, errors);
    if (next.do === "give_back") return await giveBack(identity, trying, reasonOf(error));
    if (next.do === "hold") { save(identity, { ...trying, held: true }); publish(); }
    else {
      save(identity, { ...trying, serverErrors: next.serverErrors });
      if (!signal.aborted) sendAfter(identity, retryDelay(next.serverErrors));
    }
    return "waiting";
  }
  counted.add(saved.operationId);
  window.localStorage.removeItem(storageKey(identity));
  // The decision is settled when the server answers. The screens catch up after it.
  if (!answering.has(identity)) settling.set(identity, trying);
  publish();
  void refreshScreen().catch(() => {}).finally(() => { if (settling.delete(identity)) publish(); });
  return "went_through";
}
function sendAfter(identity: string, delay: number): void {
  clearTimeout(timers.get(identity));
  timers.set(identity, setTimeout(() => { timers.delete(identity); void send(identity); }, delay));
}
/** The receipt first, then the same command under the same operation ID. */
async function exchange(saved: SavedDecision, signal: AbortSignal): Promise<DecisionReceipt> {
  const path = `/api/tickets/${encodeURIComponent(saved.ticketId)}/decision-operations/${encodeURIComponent(saved.operationId)}`;
  const options = { cache: "no-store", signal, limitMs: requestLimitMs } as const;
  const found = validateDecisionResponse(await fetchJson(path, options), saved, true);
  if (found) return found;
  const body = await commandToSend(saved);
  return validateDecisionResponse(await fetchJson(path, { ...options, method: "POST", body }), saved, false)!;
}
const FILES_MISSING = { code: "files_missing", message: "The files are no longer on this device. Attach them again." };
async function commandToSend(saved: SavedDecision): Promise<DecisionCommand> {
  if (!saved.attachmentCount) return saved.command;
  const attachments = await decisionAttachments(saved);
  if (attachments.length !== saved.attachmentCount) throw new PlannerFetchError(FILES_MISSING.message, FILES_MISSING.code, { status: 400, isPlannerError: true });
  return { ...saved.command, attachments };
}
/** The code for a decision that the server could not save in five tries. */
const SERVER_ERRORS = "server_errors";
/** The code for a decision on a Ticket that the server does not have any more. */
export const TICKET_DELETED = "ticket_deleted";
const DELETED = { code: TICKET_DELETED, message: "The Worker was deleted." };
const saysDeleted = (error: unknown) => error instanceof PlannerFetchError && error.isPlannerError && error.status === 404;
function reasonOf(error: unknown): ReturnedDecision["reason"] {
  if (saysDeleted(error)) return DELETED;
  return error instanceof PlannerFetchError && error.isPlannerError && (error.status ?? 500) < 500
    ? { code: error.code, message: error.message }
    : { code: SERVER_ERRORS, message: "Regular Staff couldn't save it. Try again." };
}
async function giveBack(identity: string, saved: SavedDecision, { code, message }: ReturnedDecision["reason"]): Promise<DecisionOutcome> {
  // Written before the waiting copy goes, so a crash between the two loses nothing.
  write(returnedPrefix + identity, { ...saved, reason: { code, message } } as ReturnedDecision);
  window.localStorage.removeItem(storageKey(identity));
  publish();
  void refreshScreen();
  return "came_back";
}
/** What the server says of the Ticket of a returned decision. Null when it gives no answer. */
export async function returnedTicket(decision: ReturnedDecision): Promise<"waits" | "settled" | "deleted" | null> {
  try {
    const { pending_proposal } = await fetchJson<TicketDetail>(`/api/tickets?id=${encodeURIComponent(decision.ticketId)}&detail=full`);
    return pending_proposal ? "waits" : "settled";
  } catch (error) {
    if (!saysDeleted(error)) return null;
    write(returnedPrefix + identityOf(decision), { ...decision, reason: DELETED } as ReturnedDecision);
    publish();
    return "deleted";
  }
}

/**
 * Save a decision, then send it. This ends with its outcome, or with "waiting" when the
 * connection is down or gives no answer in time. It throws only if the decision was not saved.
 */
export async function submitReviewDecision(ticketId: string, field: string, decision: ReviewDecision): Promise<DecisionOutcome> {
  const { attachments = [], ...body } = decision.body;
  const command = JSON.parse(JSON.stringify({ decision: decision.action, field, ...body })) as SavedDecision["command"];
  const identity = decisionIdentity(ticketId, command.proposal_id);
  answering.add(identity);
  try {
    await locked(identity, async () => {
      const previous = recall(identity);
      if (previous) {
        if (canonical(previous.command) === canonical(command) && previous.attachmentCount === (attachments.length || undefined)) return;
        throw new Error("A decision on this proposal already waits to go.");
      }
      save(identity, { version: 1, ticketId, operationId: crypto.randomUUID(), command,
        ...(attachments.length ? { attachmentCount: attachments.length, attachments } : {}), lastTryAt: null, serverErrors: 0 });
      // The new decision replaces an earlier one that came back.
      forgetReturnedDecisions(entry => entry.ticketId === ticketId);
      publish();
    });
    if (!connection) return "waiting";
    return await Promise.race([send(identity),
      new Promise<DecisionOutcome>(resolve => setTimeout(() => resolve("waiting"), DECISION_ANSWER_MS))]);
  } finally {
    // The card moves on first, then the screens hear that the decision waits.
    if (answering.delete(identity)) setTimeout(publish);
  }
}

/** Take back a decision that no send started for. Null when it is too late: the decision goes. */
export async function undoReviewDecision(identity: string): Promise<SavedDecision | null> {
  return locked(identity, async held => {
    const saved = held ? recall(identity) : null;
    if (!saved || saved.lastTryAt !== null) return null;
    window.localStorage.removeItem(storageKey(identity));
    publish();
    return saved;
  }, true);
}
