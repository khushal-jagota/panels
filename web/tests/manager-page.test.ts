import { describe, expect, it } from "vitest";
import { workItemWorkGroups } from "../src/lib/workItemPresentation";
import { workspaceUnreadConversationCount } from "../src/lib/workspaceMessageDiscovery";
import type { ManagerWorkspaceTicket } from "../src/lib/types";
import { render } from "svelte/server";
import PageDocument from "../src/components/pageKit/PageDocument.svelte";

// The server decides each Ticket's group (server/navigation/views/logic.test.ts holds its table).
// The page keeps the rows it was given, in their groups, and counts unread conversations apart.
const ticket = (id:string, overrides:Partial<ManagerWorkspaceTicket> = {}): ManagerWorkspaceTicket => ({
  id, title:id, recap:"",recap_preview:"", is_backlogged:false, stage:"needs_implementation", activity_at:1,
  ticket_status:"agent_owned", group:"agent", has_pending_proposal:false,
  gating_field:null, blocked:false, worker_type:"coding", awaiting_reply:false, awaiting_answer:false, awaiting_approval:false, awaiting_agent_approval:false, assigned:false, agent_state:"idle", conversation_id:`conversation-${id}`,
  ...overrides
});
describe("complete manager page groups", () => {
  it("places unread Workers by their group while preserving original dot and distinct count facts", () => {
    const rows = [ticket("live",{awaiting_reply:true}), ticket("done",{stage:"done",group:"done",awaiting_reply:true}),
      ticket("alias",{awaiting_reply:true,conversation_id:"conversation-live"})];
    const groups = workItemWorkGroups(rows);
    expect(groups.map((group)=>group.key)).toEqual(["agent","done"]);
    expect(groups[0].tickets[1]).toBe(rows[0]);
    expect(workspaceUnreadConversationCount(groups[0].tickets)).toBe(1);
    expect(groups[1].tickets[0].awaiting_reply).toBe(true);
  });
  it("retains the shared group order and every row without changing input", () => {
    const rows = [ticket("done",{group:"done"}), ticket("blocked",{group:"blocked"}), ticket("error",{group:"errored"}),
      ticket("answer",{group:"awaiting_answer"}), ticket("approval",{group:"awaiting_approval"}),
      ticket("owner",{group:"assigned"}), ticket("empty",{group:"empty"}), ticket("held",{group:"backlog"})];
    const groups = workItemWorkGroups(rows);
    expect(groups.map((group)=>group.key)).toEqual(["awaiting_approval","awaiting_answer","assigned","errored","backlog","empty","blocked","done"]);
    expect(groups.flatMap((group)=>group.tickets)).toHaveLength(rows.length);
    expect(groups.at(-1)?.label).toBe("Done");
    expect(groups.at(-1)?.tickets[0]).toBe(rows[0]);
  });
});

it("keeps card links separate from plain titles, code and unsafe destinations", () => {
  const { body } = render(PageDocument, { props: { document: {
    kind: "headroom.page", version: 1, title: "[Plans](/files/report.md)", summary: "See [Guide][g]\n\n[g]: /files/guide.html",
    blocks: [{ type: "callout", id: "next", tone: "neutral",
      text: "[Setup](/files/setup.html) and [Plan](https://example.org/a(b))\n`[sample](url)` [bad](javascript:bad)" }]
  } } });
  expect(body).toContain('href="/files/setup.html"');
  expect(body).toContain('href="https://example.org/a(b)"');
  expect(body).toContain('target="_blank"');
  expect(body).toContain("[sample](url)");
  expect(body).not.toContain('href="javascript:');
  expect(body).not.toContain("/files/report.md");
  expect(body).toContain("Plans");
  expect(body).toContain('href="/files/guide.html"');
  expect(body).not.toContain("[g]:");
});
