import { ConversationWireError, type SentMessagePiece } from "./wire";
import { PlannerFetchError } from "../api";
import { SEND_REQUEST_LIMIT_MS } from "../requestLimit/config";

/**
 * Only a 4xx server refusal means the text got nowhere; a timeout or dropped request may still
 * have landed.
 */
export function theServerRefusedTheSend(error: unknown): boolean {
  if (!(error instanceof ConversationWireError) && !(error instanceof PlannerFetchError)) return false;
  const status = error.status;
  return status !== undefined && status >= 400 && status < 500;
}

export type MachineOfflineRefusal = { reason: string; detail: string };
export function theMachineIsOfflineRefusal(error: unknown): MachineOfflineRefusal | null {
  if (!theServerRefusedTheSend(error)) return null;
  const detail = (error as { detail?: unknown }).detail;
  if (detail === null || typeof detail !== "object" || !("away_machine_id" in detail)) return null;
  return {
    reason: "The machine is offline",
    detail: (error as Error).message
  };
}

export function mintSentMessageId(sentAtUnixMilliseconds = Date.now()): string {
  return `${sentAtUnixMilliseconds.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Deliberately long: a large upload on a poor uplink takes about 2.5 minutes, and a shorter wait
 * puts a frightening error on a message about to succeed.
 */
export const SEND_DEADLINE_MILLISECONDS = 3 * 60 * 1000;

export function sendRequestLimitMs(content: readonly SentMessagePiece[]): number {
  return content.some((piece) => piece.piece === "image" || piece.piece === "file")
    ? SEND_DEADLINE_MILLISECONDS
    : SEND_REQUEST_LIMIT_MS;
}

