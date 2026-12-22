import { describe, expect, it } from "vitest";

import { workItemWorkGroups } from "../src/lib/workItemPresentation";

const quiet = {
  id: "t_1",
  title: "A Ticket",
  stage: "needs_implementation",
  ticket_status: "agent_owned",
  group: "agent",
  awaiting_reply: false,
  awaiting_answer: false,
  awaiting_approval: false,
  awaiting_agent_approval: false,
  assigned: false,
  agent_state: "working"
} as const;

describe("a worker waiting on an answer", () => {
  it("is not called a message on the Manager page", () => {
    expect(workItemWorkGroups([{ ...quiet, group: "awaiting_answer", awaiting_answer: true }])[0].label).toBe("Needs User answer");
  });

});

describe("an unread message", () => {
  it("keeps its own mark on every screen", () => {
    expect(workItemWorkGroups([{ ...quiet, awaiting_reply: true }])[0].label).toBe("Worker owned");
  });

});
