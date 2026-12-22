import type { Principal } from "../types";
import type { SentMessagePiece } from "../conversation/wire";

/** Mirrors planner.tickets.contracts: decision operations own the transition receipt. */
export type DecisionCommand = {
  decision: "approve" | "send_back";
  field: string;
  proposal_id: number;
  message?: string | null;
  expected_stage_reviewers?: Record<string,Principal|null>;
  next_ceiling?: string | null;
  next_holder?: Principal | null;
  /** Pictures and files sent with the note, as the conversation composer sends them. */
  attachments?: SentMessagePiece[];
};
export type DecisionReceipt = {
  operation_id: string;
  ticket_id: string;
  decision: DecisionCommand["decision"];
  field: string;
  proposal_id: number;
  outcome: "applied" | "refused";
  transition: {
    stage: string;
    ceiling: string;
    ceiling_holder: Principal;
    ticket_status: string;
    proposal_id: number;
  } | null;
  error: { code: string; message: string; detail: unknown } | null;
  created_at: number;
};
export type SavedDecision = {
  version: 1;
  ticketId: string;
  operationId: string;
  /** Without `attachments`, which stand beside it. An older version refuses a command that has them. */
  command: Omit<DecisionCommand, "attachments">;
  /** An older version keeps the decision when it finds this count and not the files. */
  attachmentCount?: number;
  /** The uploads of the note. An older version kept them in the draft store of one tab. */
  attachments?: SentMessagePiece[];
  /** When the last send started. Null means that none did, so Undo is still exact. An entry from
   *  an older version has no such field: it counts as sent. */
  lastTryAt?: number | null;
  /** How many answers were errors of the server. */
  serverErrors?: number;
  /** The server wants an update or a sign-in first, so no timer runs until the next connection. */
  held?: boolean;
};
/** A decision that did not count. It waits, with its reason, until the owner decides again. */
export type ReturnedDecision = SavedDecision & { reason: { code: string; message: string } };
