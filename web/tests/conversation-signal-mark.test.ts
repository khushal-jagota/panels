import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import ConversationSignalMark from "../src/components/ConversationSignalMark.svelte";

describe("exact conversation signal marks", () => {
  it("shows one mark with message, then working, then setting-up precedence, and none when quiet or absent", () => {
    const states = [
      [null, null, null],
      [{ working: false, message_for_owner: false }, null, null],
      [{ working: true, message_for_owner: false }, "working", "Working"],
      [{ working: false, message_for_owner: true }, "message", "Unread message"],
      [{ working: true, message_for_owner: true }, "message", "Unread message"],
      [{ working: false, message_for_owner: false, setting_up: true }, "setting_up", "Setting up"],
      [{ working: true, message_for_owner: false, setting_up: true }, "working", "Working"]
    ] as const;
    for (const [signal, mark, label] of states) {
      const html = render(ConversationSignalMark, {
        props: { signal, conversationId: "conversation-exact" }
      }).body;
      const state = JSON.stringify(signal);
      if (mark === null) expect.soft(html, state).not.toContain("data-conversation-signal");
      else {
        expect.soft(html, state).toContain(`data-conversation-signal="${mark}"`);
        expect.soft(html, state).toContain(`aria-label="${label}"`);
        expect.soft(html, state).toContain('data-conversation-id="conversation-exact"');
      }
    }
  });
});

import { railFocus } from "../src/lib/railFocus.svelte";
import WorkerRow from "../src/components/WorkerRow.svelte";
import WorkspaceRailCard from "./fixtures/RailCardWithQueryClient.svelte";
import { applySeatChanges, seatChanges } from "../src/lib/crew/logic/seats";

describe("shared conversation signal consumers", () => {
  it("forwards mixed signal identity through the actual Worker and manager consumers", () => {
    const signal = { working: true, message_for_owner: true };
    const worker = render(WorkerRow, { props: {
      ticket: {
        id:"worker", title:"[Worker](/files/profile.md)", stage:"needs_implementation", ticket_status:"agent", group:"agent",
        awaiting_reply:false, awaiting_answer:false, awaiting_approval:false, awaiting_agent_approval:false,
        assigned:false, agent_state:"working", conversation_signal:signal, conversation_id:"worker-mixed-exact"
      }
    } }).body;
    const manager = () => render(WorkspaceRailCard, { props: { card: {
      id: "item-mixed", colour: "colour-1", href: "#/workspace/manager/item-mixed", ticketHref: (id: string) => `#/workspace/${id}`, title: "[Manager](/files/profile.md)", signal, conversationId: "manager-mixed-exact",
      selected: false, selectedTicketId: null, groups: [], onSelect: () => {},
      onTicket: () => {}, onSettle: () => {}, onHover: () => {}, onWorkerHover: () => {}, onLeave: () => {}
    } } }).body;
    const compact = manager();
    const previous = railFocus.setting;
    try {
      railFocus.setting = 0;
      const picture = manager();
      for (const [html, id] of [[worker, "worker-mixed-exact"], [compact, "manager-mixed-exact"], [picture, "manager-mixed-exact"]]) {
        expect(html).not.toContain("/files/profile.md");
        expect(html).toContain(`data-conversation-id="${id}"`);
        expect(html).toContain('data-conversation-signal="message"');
        expect(html).toContain('aria-label="Unread message"');
        expect(html).not.toContain('data-conversation-signal="working"');
      }
      // A figure is one Ticket: a stop empties only its own place, and the next Ticket takes that place.
      const stop = seatChanges(["a", "b", "c"], ["a", "c"]);
      expect(applySeatChanges(["a", "b", "c"], stop)).toEqual(["a", null, "c"]);
      expect(seatChanges(["a", null, "c"], ["a", "c", "d", "e"])).toEqual([{ place: 1, ticket: "d" }]);
    } finally {
      railFocus.setting = previous;
    }
  });

  it("does not let child activity supply a Chief mark", () => {
    const html = render(WorkspaceRailCard, { props: { card: {
      id: "chief", href: "#/workspace/chief-of-staff", ticketHref: (id: string) => `#/workspace/${id}`, title: "Chief", chief: true, selected: false, selectedTicketId: null,
      groups: [{key:"approval_message",cards:[{
        id:"child",title:"Child",stage:"done",ticket_status:"empty",group:"awaiting_approval",
        awaiting_reply:false,awaiting_answer:false,awaiting_approval:true,awaiting_agent_approval:false,
        assigned:false,agent_state:"idle",conversation_id:"child-exact",
        conversation_signal:{working:true,message_for_owner:true}
      }]}], onSelect: () => {}, onTicket: () => {}, onSettle: () => {},
      onHover: () => {}, onWorkerHover: () => {}, onLeave: () => {}
    } } }).body;
    expect(html).toContain('data-conversation-id="child-exact"');
    expect(html).not.toContain('data-conversation-signal="working"');
    // The child's row carries its own mark, and its unread message outranks its approval (owner):
    // the dot, once, and no Review icon. The Chief's header carries none of the child's activity.
    expect(html.match(/data-conversation-signal="message"/g)).toHaveLength(1);
    expect(html).not.toContain('data-approval-mark="owner"');
  });
});
