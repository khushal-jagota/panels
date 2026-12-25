import type { Principal } from "../types";
import type { SentMessagePiece } from "../conversation/wire";
import type { CountedEntry, Returned } from "../outbox/countedOutbox";

export type DecisionCommand = {
  decision: "approve" | "send_back";
  field: string;
  proposal_id: number;
  message?: string | null;
  expected_stage_reviewers?: Record<string,Principal|null>;
  next_ceiling?: string | null;
  next_holder?: Principal | null;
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
export type SavedDecision = CountedEntry & {
  version: 1;
  ticketId: string;
  /** Without `attachments`, which stand beside it. An older version refuses a command that has them. */
  command: Omit<DecisionCommand, "attachments">;
  /** The words in the note box, when the message also carries answers from HTML. */
  noteAlone?: string;
  /** An older version keeps the decision when it finds this count and not the files. */
  attachmentCount?: number;
  /** The uploads of the note. An older version kept them in the draft store of one tab. */
  attachments?: SentMessagePiece[];
  /** Local keys by upload ID. They never enter the command. */
  fileKeys?: Record<string, string>;
};
/** A decision that did not count. It waits, with its reason, until the owner decides again. */
export type ReturnedDecision = Returned<SavedDecision>;
