import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import WorkerProposalCard from "../src/components/WorkerProposalCard.svelte";
import { buildLifecycle } from "../src/lib/lifecycle";
import type { PendingTicketProposal } from "../src/lib/types";
import {
  buildProposalApproveDecision,
  buildProposalSendBackDecision,
  proposalContentIdentity,
  proposalNote
} from "../src/lib/review/proposalState";

const baseProposal: PendingTicketProposal = {
  field: "what_changes",
  body: "Original proposal body",
  proposed_by: "worker",
  created_at: 1_700_000_000,
  proposal_id: 4
};

function proposalWith(overrides: Partial<PendingTicketProposal>): PendingTicketProposal {
  return { ...baseProposal, ...overrides };
}

describe("WorkerProposalCard draft retention and revision tracking", () => {
  it("keeps proposal content identity unchanged across proposal id bumps and changes on any content change", () => {
    const base = proposalContentIdentity(baseProposal);
    expect(proposalContentIdentity(proposalWith({ proposal_id: 5 }))).toBe(base);
    expect(proposalContentIdentity(proposalWith({ field: "plan" }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ created_at: baseProposal.created_at + 1 }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ proposed_by: "chief" }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ body: "Revised body" }))).not.toBe(base);
  });

  it("keeps unsaved note drafts and submits the latest proposal id after a holder change", () => {
    const card = proposalNote("t_1", baseProposal);
    card.text = "Keep this draft note across holder change";
    const current = proposalWith({ proposal_id: 5 });
    const afterHolderTransfer = proposalNote("t_1", current);
    const approvePayload = buildProposalApproveDecision({
      proposal: current,
      message: afterHolderTransfer.text,
      finalApproval: false,
      nextCeiling: "needs_implementation",
      nextHolder: { kind: "owner", id: "owner" }
    });
    expect(approvePayload).toEqual({
      action: "approve",
      body: {
        message: "Keep this draft note across holder change",
        next_ceiling: "needs_implementation",
        next_holder: { kind: "owner", id: "owner" },
        proposal_id: 5
      }
    });

    const sendBackPayload = buildProposalSendBackDecision({
      proposal: current,
      message: afterHolderTransfer.text
    });
    expect(sendBackPayload).toEqual({
      action: "send_back",
      body: {
        message: "Keep this draft note across holder change",
        proposal_id: 5
      }
    });
  });

  it("shares the note only with the same proposal and keeps edits made during a decision", () => {
    const card = proposalNote("t_2", baseProposal);
    const page = proposalNote("t_2", baseProposal);
    card.text = "Check the link";
    const sent = page.text;
    expect(sent).toBe("Check the link");
    expect(proposalNote("t_3", baseProposal).text).toBe("");
    expect(proposalNote("t_2", proposalWith({ body: "New plan", proposal_id: 6 })).text).toBe("");
    page.text = "One more thing";
    card.clearSubmitted(sent);
    expect(card.text).toBe("One more thing");
    page.clearSubmitted(page.text);
    expect(card.text).toBe("");
  });

  it("names the command and links its run record on the Ticket page and in Review, not over the composer", () => {
    const lifecycle = buildLifecycle({ worker_type: null, worker_profile_id: null, label: "Checked",
      stages: [
        { id: "needs_work", label: "Work", gating_field: "work", ownership_mode: "worker", is_terminal: false },
        { id: "needs_checks", label: "Checks", gating_field: "checks", ownership_mode: "command", is_terminal: false },
        { id: "done", label: "Done", gating_field: null, ownership_mode: null, is_terminal: true }],
      fields: [{ id: "work", label: "Work" }, { id: "checks", label: "Checks" }],
      advance: { needs_work: "needs_checks", needs_checks: "done" }, ceiling_range: ["needs_work", "needs_checks", "done"], default_ceiling: "needs_checks" });
    const card = (props: { step?: boolean; composerOnly?: boolean; stage?: string; field?: string }) => render(WorkerProposalCard, { props: {
      ticketId: "t_1", lifecycle, stage: props.stage ?? "needs_checks", ceiling: "needs_checks", holder: { kind: "owner", id: "owner" }, manager: null,
      proposal: proposalWith({ field: props.field ?? "checks", proposed_by: "command", command_run: { run_record: "command-runs/7", checkout_changed: false } }),
      onAccept: async () => {}, onScope: async () => {}, onReturn: async () => {}, ...props } }).body;
    for (const body of [card({ step: true }), card({})]) {
      expect(body).toContain("Proposed by the command");
      expect(body).toContain('href="/files/tickets/t_1/artifacts/command-runs/7/run.json"');
    }
    for (const body of [card({ step: true }), card({}), card({ composerOnly: true })]) {
      expect(body).not.toContain("data-conversation-add");
      expect(body).not.toContain("data-conversation-file-input");
    }
    expect(card({ composerOnly: true })).not.toContain("Proposed by the command");
    const workerCard = card({ stage: "needs_work", field: "work" });
    expect(workerCard).toContain("data-conversation-add");
    expect(workerCard).toContain("data-conversation-file-input");
  });
});
