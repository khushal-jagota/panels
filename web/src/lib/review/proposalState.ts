import type { PendingTicketProposal, Principal } from "../types";
import { textDraft } from "../conversation/composerDraft";
import { openAttachmentDraft, publishAttachmentDraft, withMissingUploads } from "../conversation/attachmentUploads/uploads";
import type { SentMessagePiece } from "../conversation/wire";
import type { ReviewDecision } from "./decision";

export function proposalContentIdentity(
  proposal: Pick<PendingTicketProposal, "field" | "created_at" | "proposed_by" | "body">
): string {
  return JSON.stringify([proposal.field, proposal.created_at, proposal.proposed_by, proposal.body]);
}

export function proposalNoteKey(ticketId: string, proposal: PendingTicketProposal): string {
  return `proposal:${ticketId}:${proposalContentIdentity(proposal)}`;
}

export function proposalNote(ticketId: string, proposal: PendingTicketProposal) {
  return textDraft(proposalNoteKey(ticketId, proposal));
}

/** The words and files that the owner put under one version of a proposal move to another version. */
export function moveNote(ticketId: string, from: PendingTicketProposal, to: PendingTicketProposal): void {
  const old = proposalNote(ticketId, from), next = proposalNote(ticketId, to);
  // A change to the review plan gives the same content a new proposal ID, and both share one note.
  if (old.text && proposalNoteKey(ticketId, from) !== proposalNoteKey(ticketId, to)) {
    next.text = [next.text, old.text].filter(Boolean).join("\n\n");
    old.text = "";
  }
  const files = (proposal: PendingTicketProposal) => `proposal:${ticketId}:${proposal.proposal_id}`;
  const left = openAttachmentDraft(files(from));
  if (!left.length) return;
  publishAttachmentDraft(files(to), withMissingUploads(openAttachmentDraft(files(to)), left));
  publishAttachmentDraft(files(from), []);
}

export function buildProposalApproveDecision(input: {
  proposal: Pick<PendingTicketProposal, "proposal_id">;
  message: string;
  attachments?: SentMessagePiece[];
  finalApproval: boolean;
  expectedReviewers?: Record<string,Principal|null>;
  nextCeiling?: string;
  nextHolder: Principal;
}): ReviewDecision {
  return {
    action: "approve",
    body: {
      message: input.message || null,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(!input.finalApproval ? { ...(input.expectedReviewers ? {expected_stage_reviewers:input.expectedReviewers} : {}), next_ceiling: input.nextCeiling, next_holder: input.nextHolder } : {}),
      proposal_id: input.proposal.proposal_id
    }
  };
}

export function buildProposalSendBackDecision(input: {
  proposal: Pick<PendingTicketProposal, "proposal_id">;
  message: string;
  attachments?: SentMessagePiece[];
}): ReviewDecision {
  return {
    action: "send_back",
    body: {
      message: input.message,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      proposal_id: input.proposal.proposal_id
    }
  };
}
