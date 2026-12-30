/** Risk: A creation line links the wrong destination or keeps a link after deletion. */
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { render } from "svelte/server";
import { expect, it, vi } from "vitest";
import { PlannerFetchError } from "../src/lib/api";
import { rowForBody } from "../src/lib/conversation/view/presentation";

const reads = vi.hoisted(() => new Map<string, { data: { title: string }; error?: Error }>());
vi.mock("@tanstack/svelte-query", async (actual) => ({
  ...(await actual<object>()),
  createQuery: (options: () => { queryKey: string[] }) => reads.get(options().queryKey[1]),
}));

function draw(): string {
  const rows = [
    rowForBody(
      { key: "e4", source_sequence: 4, created_at: 4 },
      { kind: "manager_created", manager_id: "m_synthetic", title: "Original Manager" },
    ),
    rowForBody(
      { key: "e5", source_sequence: 5, created_at: 5 },
      { kind: "ticket_created", ticket_id: "t_synthetic", title: "Original task" },
    ),
  ];
  return render(ConversationTranscript, {
    props: {
      lens: "focus",
      conversationId: "c",
      projectedItems: rows.map(row => ({ kind: "row" as const, key: row.key, row, behindTheFoldOf: null })),
    },
  }).body;
}

it("keeps each creation link on its own title until that destination is deleted", () => {
  reads.set("m_synthetic", { data: { title: "Research" } });
  reads.set("t_synthetic", { data: { title: "Check notes" } });
  const html = draw();
  expect(html).toContain('href="#/workspace/manager/m_synthetic"');
  expect(html).toContain("Manager created");
  expect(html).toContain("Research");
  expect(html).toContain('href="#/workspace/t_synthetic"');
  expect(html).toContain("Task created");
  expect(html).toContain("Check notes");

  const missing = new PlannerFetchError("Gone", "not_found", { status: 404 });
  reads.get("m_synthetic")!.error = missing;
  const remaining = draw();
  expect(remaining).toContain("Manager deleted");
  expect(remaining).toContain("Original Manager");
  expect(remaining).not.toContain("Research");
  expect(remaining).not.toContain('href="#/workspace/manager/m_synthetic"');
  expect(remaining).toContain('href="#/workspace/t_synthetic"');

  reads.get("t_synthetic")!.error = missing;
  const deleted = draw();
  expect(deleted).toContain("Original task");
  expect(deleted).toContain("Task deleted");
  expect(deleted).not.toContain("href=");
  expect(deleted).not.toContain("aria-expanded");
});
