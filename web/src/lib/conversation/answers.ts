import { fetchJson, PlannerFetchError, type FetchOptions } from "../api";
import { CountedOutbox, type CountedEntry, type Outcome } from "../outbox/countedOutbox";
import { afterFailure } from "../review/sendFailure";
import type { AnswerFate, UserInputAnswers } from "./wire";

// Answers to a permission ask or a question, from the conversation page and from Review. The outbox
// saves each one first, so an answer that got no reply goes again after a look at its receipt, and
// one question never gets two answers. A key request never comes here: its secret is not stored.

export type AnswerWords = { optionId: string } | { answers: UserInputAnswers };
export type SavedAnswer = CountedEntry & AnswerWords & {
  conversationId: string;
  askId: string;
  /** Its card in Review, when it was pressed there. */
  reviewAsk?: string;
};
export type AnswerOutcome = Outcome<AnswerFate>;

/** The backend did not take the answer. Each screen has its own words for it. */
export const ANSWER_REFUSED = "answer_refused";
/** What an answer says while it waits: it was sent, and no reply came. */
export const ANSWER_WAITS = "The server could not be reached.";

export function answerTarget(conversationId: string, askId: string): string {
  return JSON.stringify([conversationId, askId]);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readAnswer(saved: string, target: string): SavedAnswer {
  const value: unknown = JSON.parse(saved);
  if (!isObject(value) || typeof value.operationId !== "string" || !value.operationId
    || typeof value.conversationId !== "string" || typeof value.askId !== "string"
    || answerTarget(value.conversationId, value.askId) !== target
    || !(typeof value.optionId === "string" || isObject(value.answers))) throw new Error("unreadable");
  return value as unknown as SavedAnswer;
}
/** The same answer always has the same ID, so a second press after an unknown result cannot count twice. */
async function answerOperationId(conversationId: string, askId: string, answer: AnswerWords): Promise<string> {
  const content = "optionId" in answer ? answer.optionId : Object.entries(answer.answers).sort(([left], [right]) => left.localeCompare(right));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([conversationId, askId, content])));
  return `answer-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** The conversation routes refuse with a `detail` sentence, which becomes the message. A proxy's answer has none. */
const fromConversationRoute = (error: unknown): error is PlannerFetchError =>
  error instanceof PlannerFetchError && error.code === "http_error" && error.message !== `HTTP ${error.status}`;
export function conversationRefused(error: unknown): boolean {
  return fromConversationRoute(error)
    && afterFailure(new PlannerFetchError(error.message, error.code, { status: error.status, isPlannerError: true }), 0).do === "give_back";
}
async function conversationFetch<T>(path: string, options: FetchOptions): Promise<T> {
  try { return await fetchJson<T>(path, options); }
  catch (error) {
    if (fromConversationRoute(error)) throw new PlannerFetchError(error.message, error.code, { status: error.status, isPlannerError: true });
    throw error;
  }
}
function fateOf(value: unknown): AnswerFate {
  if (value === "applied" || value === "saved" || value === "refused") return value;
  throw new Error("The result of the answer is unconfirmed.");
}

export const answers = new CountedOutbox<SavedAnswer, AnswerFate>({
  prefix: "panels:outbox:answers:",
  returnedPrefix: "panels:outbox:answers-returned:",
  lockPrefix: "panels:outbox:answers:",
  read: readAnswer,
  same: (held, next) => held.operationId === next.operationId,
  says: {
    alreadyWaits: "An answer to this question already waits to go.",
    noStorage: "Browser storage must be available before an answer.",
    noLocks: "This browser cannot safely coordinate answers across tabs.",
  },
  async exchange(saved, limits) {
    const conversation = `/api/conversation/conversations/${encodeURIComponent(saved.conversationId)}`;
    const operation_id = saved.operationId;
    if (saved.lastTryAt !== null) {
      const { receipt } = await conversationFetch<{ receipt: { fate: unknown } | null }>(
        `${conversation}/answer-receipts/${encodeURIComponent(operation_id)}`, { cache: "no-store", ...limits });
      if (receipt) return { answer: fateOf(receipt.fate) };
    }
    const [path, body] = "optionId" in saved
      ? ["permission-answers", { ask_id: saved.askId, option_id: saved.optionId, operation_id }]
      : ["user-input-answers", { request_id: saved.askId, answers: saved.answers, operation_id }];
    const fate = fateOf((await conversationFetch<{ fate: unknown }>(`${conversation}/${path}`, { method: "POST", body, ...limits })).fate);
    return fate === "refused" ? { refused: { code: ANSWER_REFUSED, message: "The backend did not take that answer." } } : { answer: fate };
  },
  // A saved answer still waits for its machine, and its card says so.
  hides: (saved, fate) => fate === "applied" ? saved.reviewAsk ?? null : null,
});

/** Save an answer, then send it. It throws if the answer was not saved, or with the server's own refusal. */
export async function submitAnswer(conversationId: string, askId: string, answer: AnswerWords, reviewAsk?: string): Promise<AnswerFate | "waiting"> {
  const target = answerTarget(conversationId, askId);
  const outcome = await answers.submit(target, {
    operationId: await answerOperationId(conversationId, askId, answer), conversationId, askId, ...answer, ...(reviewAsk ? { reviewAsk } : {}),
  });
  if (outcome.is === "waiting") return "waiting";
  if (outcome.is === "counted") return outcome.answer ?? "applied";
  // The screen that pressed says why, now. Only one that came back later is kept for its card.
  answers.forget(found => found.target === target);
  if (outcome.reason.code === ANSWER_REFUSED) return "refused";
  throw new Error(outcome.reason.message);
}
