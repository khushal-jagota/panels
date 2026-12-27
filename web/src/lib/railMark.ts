import { TICKET_GROUPS, type TicketGroup, USER_REVIEW, staffReviewLabel, ERRORED, PAIRED, waitingRequestLabel } from "../../../server/tickets/logic/status_presentation";
import type { WorkItemTicketFacts } from "./workItemPresentation";

export type RailMarkKind = "review" | "message" | "answer" | "paired" | "errored" | "working" | "running_command" | "setting_up" | "agent_review";

export type RailMark = { kind: RailMarkKind; name: string; place: RailMarkPlace };

const placesByGroup = {
  awaiting_approval: ["review", "approval_message"],
  awaiting_answer: ["dot"],
  assigned: ["paired"],
  errored: ["errored"],
  status_awaiting_approval: ["agent_review"],
  agent: ["working"],
  empty: ["idle"]
} as const;
export const RAIL_MARK_PLACES = TICKET_GROUPS.flatMap((key) =>
  key in placesByGroup ? [...placesByGroup[key as keyof typeof placesByGroup]] : []
);
export type RailMarkPlace = (typeof RAIL_MARK_PLACES)[number];

/** The mark of each group: on its rows in the sidebar, and on its heading on a Manager page. */
const MARK_BY_GROUP = {
  awaiting_approval: "review",
  awaiting_answer: "answer",
  assigned: "paired",
  errored: "errored",
  status_awaiting_approval: "agent_review",
  agent: "working",
  blocked: "blocked"
} as const satisfies Partial<Record<TicketGroup, RailMarkKind | "blocked">>;
export const groupMark = (group: string) =>
  group in MARK_BY_GROUP ? MARK_BY_GROUP[group as keyof typeof MARK_BY_GROUP] : null;

/** Khushal chose this order: one mark per row, the most important first. */
export function railMark(ticket: WorkItemTicketFacts): RailMark | null {
  const signal = ticket.conversation_signal;
  const live = ticket.stage !== "done";
  if (signal?.message_for_owner) return { kind: "message", name: "Unread message", place: ticket.awaiting_approval ? "approval_message" : "dot" };
  if (ticket.awaiting_approval) return { kind: MARK_BY_GROUP.awaiting_approval, name: USER_REVIEW, place: "review" };
  if (ticket.group === "awaiting_answer") return { kind: MARK_BY_GROUP.awaiting_answer, name: waitingRequestLabel(ticket.stage_display?.label), place: "dot" };
  if (ticket.group === "assigned") return { kind: MARK_BY_GROUP.assigned, name: PAIRED, place: "paired" };
  if (ticket.group === "errored") return { kind: MARK_BY_GROUP.errored, name: ERRORED, place: "errored" };
  if (ticket.awaiting_agent_approval && !(live && signal?.working)) return { kind: MARK_BY_GROUP.status_awaiting_approval, name: staffReviewLabel(ticket.ceiling_holder), place: "agent_review" };
  if (live && signal?.working) return { kind: MARK_BY_GROUP.agent, name: "Working", place: "working" };
  if (live && signal?.running_command) return { kind: "running_command", name: "Running command", place: "working" };
  if (live && signal?.setting_up) return { kind: "setting_up", name: "Setting up", place: "working" };
  return null;
}

export const railMarkPlace = (ticket: WorkItemTicketFacts): RailMarkPlace => railMark(ticket)?.place ?? "idle";
