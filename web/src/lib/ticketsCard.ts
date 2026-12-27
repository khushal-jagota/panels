import { BACKLOGGED } from "../../../server/tickets/logic/status_presentation";
import { WORK_ITEM_TICKET_GROUPS, type WorkItemTicketFacts, type WorkItemTicketGroupKey } from "./workItemPresentation";
import type { ViewOwner, ViewWindowRequest } from "./navigation/contracts";
import { viewWindow } from "./navigation/views/owner";

/** The most rows that the server sends for one list. A longer group scrolls in its own area. */
export const LIST_WINDOW_ROWS = 60;

export type TicketsCardGroupKey = string;
export type TicketsCardGroup<T extends WorkItemTicketFacts = WorkItemTicketFacts, W = unknown> = {
  key: TicketsCardGroupKey;
  label: string;
  tickets: T[];
  total: number;
  window?: W;
};

export const TICKETS_CARD_ACTIVE_GROUPS = WORK_ITEM_TICKET_GROUPS.filter((group) => group.key !== "backlog" && group.key !== "done");
/** "Needs User review", "Needs User answer" and "Paired" start open. A reader's choice lasts as long as the window (groupsLeft.ts). */
export const ticketsCardGroupOpen = (key: string, chosen: Readonly<Record<string, boolean>>): boolean =>
  chosen[key] ?? (key === "awaiting_approval" || key === "awaiting_answer" || key === "assigned");

export function ticketsCardWindow(
  owner: ViewOwner, key: WorkItemTicketGroupKey, total: number, open: boolean,
  start = 0,
): ViewWindowRequest {
  const child_filter = key === "backlog" ? "backlogged" : key === "done" ? "done" : "active";
  return viewWindow("children", owner, {
    child_filter,
    group: child_filter === "active" ? key : "all",
    limit: open ? Math.min(total, LIST_WINDOW_ROWS) : 0,
    ...(open && start > 0 ? { start } : undefined),
  });
}

export function ticketsCardGroups<T extends WorkItemTicketFacts, W>(
  active: readonly { key: string; tickets: T[]; total: number; window?: W }[],
  backlog: { tickets: T[]; total: number; window?: W },
  done: { tickets: T[]; total: number; window?: W },
): TicketsCardGroup<T, W>[] {
  const byKey = new Map(active.map((group) => [group.key, group]));
  const groups: TicketsCardGroup<T, W>[] = TICKETS_CARD_ACTIVE_GROUPS.flatMap((definition) => {
    const group = byKey.get(definition.key);
    return group ? [{ ...group, label: definition.label }] : [];
  });
  groups.push({ key: "backlog", label: BACKLOGGED, ...backlog });
  groups.push({ key: "done", label: "Done", ...done });
  return groups.filter((group) => group.total > 0);
}
