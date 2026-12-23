import type { ConversationView } from "./wire";

export function executorAnswerAvailable(
  view: ConversationView | null,
  kind: "permission" | "user_input",
  askId: string | undefined,
  _locale?: string,
  snapshotCurrent = true
): boolean {
  if (!view || !askId || !snapshotCurrent || !view.is_running) return false;
  const pending = kind === "permission" ? view.pending_permission_ask : view.pending_user_input;
  return !!pending && ("ask_id" in pending ? pending.ask_id : pending.request_id) === askId;
}

export function executorAnswerSentence(fate: "saved" | "applied" | "unconfirmed" | undefined, name = "the machine", declined = false): string | null {
  const given = declined ? "Decline" : "Answer";
  if (fate === "saved") return `${given} saved at home; delivery to ${name} is pending.`;
  if (fate === "applied") return null;
  if (fate === "unconfirmed") return `${given} saved at home; the original request on ${name} is gone. Application is unconfirmed.`;
  return null;
}

export function executorAskUncertain(name = "the machine"): string {
  return `This request is still pending. Its current availability on ${name} is unknown.`;
}
