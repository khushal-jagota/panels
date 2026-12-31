import { PlannerFetchError } from "../../api";
import type { UpdateStatus } from "../contracts";
import { updateCard, type UpdateCardState } from "./presentation";

/** Where the person pressed an update button: a sidebar card, or the update screen over the app. */
export type UpdateActionPlace = { card: UpdateCardState | "cover"; title: string | null; status: string };
export type UpdateActionError = UpdateActionPlace & { text: string };

const statusKey = (status: UpdateStatus | undefined) => `${status?.state ?? ""}:${status?.attempt?.attempt_id ?? ""}`;

/** Null when no card of an update is on screen. A connection card never carries the error of an update. */
export function updateActionPlace(status: UpdateStatus | undefined, card: UpdateCardState | null, covered: boolean): UpdateActionPlace | null {
  if (covered) return { card: "cover", title: null, status: statusKey(status) };
  if (card === null || card === "unreachable" || card === "offline") return null;
  return { card, title: updateCard(card, status).title, status: statusKey(status) };
}

/** The update screen covers the card while a press on that card runs, so the error of the card outlives the screen. */
export function updateErrorStays(error: UpdateActionPlace, now: UpdateActionPlace | null): boolean {
  return now !== null && now.status === error.status &&
    (now.card === "cover" || (now.card === error.card && now.title === error.title));
}

/** Null for a press without an answer: the connection card or the update screen already says what happens. */
export function updateActionErrorText(cause: unknown): string | null {
  if (cause instanceof PlannerFetchError && cause.code === "network") return null;
  return cause instanceof Error ? cause.message : "The update action failed.";
}
