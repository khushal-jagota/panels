/**
 * Risk: A proposal that waits has no decisions in the chat, one that ended keeps them, an old line
 * hides that a file has no copy, or a line without a saved text goes nowhere.
 */
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import FiledProposal from "../src/components/conversation/items/FiledProposal.svelte";
import { transcriptWithOpenLine } from "./support/openedLine";
import { rowForBody } from "../src/lib/conversation/view/presentation";

const read = vi.hoisted(() => ({ data: undefined as unknown }));
const filed = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()),
  createQuery: (options: () => { queryKey: string[] }) => options().queryKey.includes("filed-proposal") ? filed : read }));

function line(text?: string, transcript = ConversationTranscript): string {
  const row = rowForBody({ key: "e4", source_sequence: 4, created_at: 4 },
    { kind: "proposal_filed", ticket_id: "t_synthetic", ticket_title: "Search", field_label: "Plan", ...(text ? { text } : {}) });
  return render(transcript, {
    props: { lens: "focus", conversationId: "c", projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }] },
  }).body;
}

const owner = { kind: "owner", id: "owner" };
const stages = [
  { id: "needs_plan", gating_field: "plan", ownership_mode: "worker", is_terminal: false },
  { id: "done", gating_field: null, ownership_mode: null, is_terminal: true },
];
function opened(waiting: number | null, archived: number | null = null, files_without_copy: string[] = []): string {
  filed.data = { value: "One search box.", proposal_id: 4, files_without_copy };
  read.data = {
    id: "t_synthetic", title: "Search", stage: "needs_plan", ceiling: "needs_plan", ceiling_holder: owner,
    stage_reviewers: { needs_plan: owner }, conversation_id: "c", manager_id: null, manager_archived_at: archived,
    workflow: { label: "Coding", stages, fields: [{ id: "plan", label: "Plan" }],
      advance: { needs_plan: "done" }, ceiling_range: ["needs_plan", "done"], default_ceiling: "needs_plan" }, field_values: {},
    pending_proposal: waiting && { field: "plan", body: "One search box.", proposed_by: "w", created_at: 4, proposal_id: waiting },
  };
  return render(FiledProposal, { props: { ticketId: "t_synthetic", conversationId: "c", sequence: 4 } }).body;
}

describe("a filed proposal in the chat", () => {
  it("opens under its line with the decisions only while it waits, or links the Ticket without a saved text", () => {
    const saved = line("One search box.");
    expect(saved).toContain("Proposed Plan");
    expect(saved).toContain('aria-expanded="false"');
    expect(saved).not.toContain("href=");
    expect(line()).not.toContain("href=");
    expect(line(undefined, transcriptWithOpenLine())).toContain('href="#/workspace/t_synthetic"');

    const waiting = opened(4);
    expect(waiting).toContain("data-send-back");
    expect(waiting).toContain("data-accept");
    for (const ended of [opened(5), opened(null), opened(4, 9)]) {
      expect(ended).not.toContain("data-accept");
    }
    expect(waiting).not.toContain("No copy was kept");
    expect(opened(5, null, ["artifacts/plan.md"])).toContain("No copy was kept of artifacts/plan.md.");
  });
});
