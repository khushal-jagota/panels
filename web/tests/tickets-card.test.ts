import { expect, it } from "vitest";
import { ticketsCardGroupOpen, ticketsCardGroups } from "../src/lib/ticketsCard";
import type { WorkItemTicketFacts } from "../src/lib/workItemPresentation";

const ticket = (id: string) => ({ id, title: id } as WorkItemTicketFacts);
const group = (key: string, tickets: WorkItemTicketFacts[]) => ({ key, tickets, total: tickets.length });
const none = { tickets: [], total: 0 };

it("draws the sidebar's groups in its order, then For later and Done, and hides empty groups", () => {
  const groups = ticketsCardGroups(
    [group("agent", [ticket("a")]), group("empty", [ticket("e")]), group("awaiting_approval", [ticket("p")]), group("status_awaiting_approval", [ticket("m")]), group("errored", [ticket("x")]), group("blocked", [])],
    { tickets: [], total: 2 }, none);
  expect(groups.map((g) => [g.key, g.label])).toEqual([
    ["awaiting_approval", "Needs your review"], ["errored", "Stuck"], ["status_awaiting_approval", "Needs Manager review"], ["agent", "With staff"], ["empty", "Empty"], ["backlog", "For later"]]);
  expect(ticketsCardGroups([group("agent", [])], none, none)).toEqual([]);
});

it("starts with Needs your review, Needs your answer and With you open, and the reader's choice wins", () => {
  for (const key of ["awaiting_approval", "awaiting_answer", "assigned", "agent", "backlog", "done"])
    expect([key, ticketsCardGroupOpen(key, {})]).toEqual([key, ["awaiting_approval", "awaiting_answer", "assigned"].includes(key)]);
  expect(ticketsCardGroupOpen("awaiting_approval", { awaiting_approval: false })).toBe(false);
  expect(ticketsCardGroupOpen("assigned", { assigned: false })).toBe(false);
  expect(ticketsCardGroupOpen("done", { done: true })).toBe(true);
});
