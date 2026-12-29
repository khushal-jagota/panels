/**
 * Risk: The projected entry draws no line, the line does not link the recorded Manager or Ticket, or it
 * still links a Manager or Ticket that was deleted.
 */
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import { PlannerFetchError } from "../src/lib/api";
import { rowForBody } from "../src/lib/conversation/view/presentation";

const read = vi.hoisted(() => ({ data: undefined as { title: string } | undefined, error: null as Error | null }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => read }));

function draw(kind: "Task" | "Manager"): string {
  const row = rowForBody(
    { key: "e4", source_sequence: 4, created_at: 4 },
    kind === "Manager"
      ? { kind: "manager_created", manager_id: "m_synthetic", title: "Title at creation" }
      : { kind: "ticket_created", ticket_id: "t_synthetic", title: "Title at creation" },
  );
  return render(ConversationTranscript, {
    props: {
      lens: "focus",
      conversationId: "c",
      projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }],
    },
  }).body;
}

describe.each([["Task", "t_synthetic"], ["Manager", "manager/m_synthetic"]] as const)("a created %s", (kind, path) => {
  it("links the line under its title now, and keeps the title from creation without a link once it is deleted", () => {
    read.error = null;
    read.data = { title: "Renamed since" };
    const html = draw(kind);
    expect(html).toContain(`href="#/workspace/${path}"`);
    expect(html).toContain("Renamed since");
    expect(html).toContain(`${kind} created`);

    read.error = new PlannerFetchError("ticket not found", "not_found", { status: 404 });
    const deleted = draw(kind);
    expect(deleted).toContain("Title at creation");
    expect(deleted).toContain(`${kind} deleted`);
    expect(deleted).not.toContain("href=");
    expect(deleted).not.toContain("aria-expanded");
  });
});
