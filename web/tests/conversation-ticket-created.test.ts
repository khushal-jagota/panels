/**
 * Risk: The projected entry draws no line, the line does not link the recorded Ticket, or it
 * still links a Ticket that was deleted.
 */
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import { PlannerFetchError } from "../src/lib/api";
import { rowForBody } from "../src/lib/conversation/view/presentation";

const read = vi.hoisted(() => ({ data: undefined as { title: string } | undefined, error: null as Error | null }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => read }));

function draw(): string {
  const row = rowForBody(
    { key: "e4", source_sequence: 4, created_at: 4 },
    { kind: "ticket_created", ticket_id: "t_synthetic", title: "Title at creation" },
  );
  return render(ConversationTranscript, {
    props: {
      lens: "focus",
      conversationId: "c",
      projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }],
    },
  }).body;
}

describe("a created Ticket", () => {
  it("links the Ticket under its title now, and keeps the title from creation without a link once it is deleted", () => {
    read.data = { title: "Renamed since" };
    const html = draw();
    expect(html).toContain('href="#/workspace/t_synthetic"');
    expect(html).toContain("Renamed since");
    expect(html).toContain("Task created");

    read.error = new PlannerFetchError("ticket not found", "not_found", { status: 404 });
    const deleted = draw();
    expect(deleted).toContain("Title at creation");
    expect(deleted).toContain("Task deleted");
    expect(deleted).not.toContain("href=");
    expect(deleted).not.toContain("aria-expanded");
  });
});
