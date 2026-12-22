import { describe, expect, it } from "vitest";

import type {
  BoardCard,
  BoardManager,
  ManagerWorkspace,
  ManagerWorkspaceTicket
} from "../src/lib/types";
import {
  type WorkItemTicketFacts
} from "../src/lib/workItemPresentation";
import { buildWorkspaceRail } from "../src/lib/workspaceRail";

function ticket(
  id: string,
  values: Partial<ManagerWorkspaceTicket> = {}
): ManagerWorkspaceTicket {
  return {
    id,
    title: id,
    recap: "",recap_preview: "",
    stage: "needs_implementation",
    activity_at: 1,
    is_backlogged: false,
    ticket_status: "empty",
    group: "empty",
    has_pending_proposal: false,
    gating_field: "implementation",
    blocked: false,
    worker_type: "coding",
    awaiting_reply: false,
    awaiting_answer: false,
    awaiting_approval: false,
    awaiting_agent_approval: false,
    assigned: false,
    agent_state: "idle",
    ...values
  };
}

function boardCard(row: ManagerWorkspaceTicket, itemId = "si_mirror"): BoardCard {
  return {
    ...row,
    deadline: null,
    project_id: null,
    project: null,
    group_project_id: null,
    group_project: null,
    stage_label: "Implementation",
    gating_field_label: "Implementation",
    is_done: row.stage === "done",
    conversation_id: null,
    employee_backend: "codex",
    manager_id: itemId,
    manager_title: "Mirror Item",
  };
}

const quiet = {
  awaiting_reply: false,
  awaiting_answer: false,
  awaiting_approval: false,
  awaiting_agent_approval: false,
  assigned: false,
  agent_state: "idle" as const
};

function workspace(rows: ManagerWorkspaceTicket[]): ManagerWorkspace {
  return {
    id: "si_mirror",
    title: "Mirror Item",
    goal: "",
    recap: "",
    project_id: "project_panels",
    project: "Panels",
    created_at: 1,
    updated_at: 1,
    manager: {
      agent_key: "manager:si_mirror",
      conversation_id: null,
      launch_configuration: {
        employee_backend: "codex",
        employee_launch_model: "sample-primary",
        employee_launch_reasoning_effort: "medium"
      }
    },
    tickets: rows,
    artifacts: [],
    conversation_history: [],
    ...quiet
  };
}

function boardItem(rows: ManagerWorkspaceTicket[]): BoardManager {
  const full = workspace(rows);
  return { id: full.id, title: full.title, recap: "",recap_preview: "",
    created_at: full.created_at, updated_at:full.created_at, conversation_id: null, tickets: rows,
    ...quiet };
}

describe("the shared Item and Ticket presentation", () => {
  it("uses complete board Item tickets even when Today has a different classification", () => {
    const today = ticket("same", { group: "assigned", assigned: true, activity_at: 1 });
    const full = ticket("same", { group: "awaiting_approval", awaiting_approval: true, activity_at: 2 });
    const offDay = ticket("off-day", { group: "awaiting_approval", awaiting_approval: true });
    const summary = boardItem([full, offDay]);
    const rail = buildWorkspaceRail([boardCard(today)], [summary]);
    expect(rail.items[0].conversationSignal).toBeUndefined();
    expect(rail.items[0].groups[0].key).toBe("review");
    expect(rail.items[0].groups[0].cards.map((row) => row.id)).toEqual(["same", "off-day"]);
    expect(buildWorkspaceRail([], []).items).toEqual([]);
  });

  it("keeps supplied board membership and order with complete children", () => {
    const summaries = [
      { ...boardItem([]), id: "si_newer", created_at: 2 },
      { ...boardItem([ticket("done", { stage: "done", group: "done" }), ticket("off-day", { group: "assigned", assigned: true })]), id: "si_mirror", created_at: 1 },
      { ...boardItem([]), id: "si_oldest", created_at: 0 },
      { ...boardItem([]), id: "si_after", created_at: 1 }
    ];
    const rail = buildWorkspaceRail([], summaries);
    expect(rail.items.map((item) => item.id)).toEqual(["si_newer", "si_mirror", "si_oldest", "si_after"]);
    expect(rail.items.find((item) => item.id === "si_mirror")?.rested).toBe(false);
    expect(rail.items.find((item) => item.id === "si_mirror")?.groups[0].cards[0].id).toBe("off-day");
  });

});
