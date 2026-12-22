import type {
  BoardCard,
  BoardManager,
} from "./types";
import {
  workItemTicketOrder,
  type WorkItemAttentionFacts,
  type WorkItemTicketFacts
} from "./workItemPresentation";
import { formatDuration } from "./conversation/transcript";
import { ERRORED, IDLE, USER_ANSWER } from "../../../server/tickets/logic/status_presentation";
import { RAIL_MARK_PLACES, railMarkPlace, type RailMarkPlace } from "./railMark";


/** Only fields the workspace presentation reads, independent of detail/config responses. */
export type WorkspaceTicket = WorkItemTicketFacts & Pick<BoardCard, 'manager' | 'manager_id' | 'manager_title'>;
export type WorkspaceManager = Pick<BoardManager,
  'id' | 'title' | 'created_at' | 'updated_at' | 'settled' | 'archived_at' | 'project_id' | 'project' | 'recap' | 'recap_preview' | 'conversation_id'>
  & WorkItemAttentionFacts & {recap_updated_at?: number | null;conversation_signal?: Partial<import('./conversationSignal').ConversationSignal>; tickets: readonly WorkItemTicketFacts[]};
/** Settled-only membership never fabricates full recap or Project facts. */
export type WorkspaceSettledManager = Pick<WorkspaceManager,
  'id' | 'title' | 'created_at' | 'updated_at' | 'conversation_id' | 'conversation_signal' | 'tickets'>
  & WorkItemAttentionFacts & {settled:true};
export type WorkspaceRailManager = WorkspaceManager | WorkspaceSettledManager;
export type WorkspaceChief = Pick<import('./types').ChiefManagementSettings,'label' | 'conversation_id'>
  & {awaiting_reply:boolean | null;conversation_signal?: Partial<import('./conversationSignal').ConversationSignal>};

/** The rows of one card that show the same mark. The sidebar draws no heading for it. */
export type WorkspaceTicketGroup = {
  key: RailMarkPlace;
  cards: WorkItemTicketFacts[];
};

export type WorkspaceRailItem = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  conversationSignal: WorkspaceManager["conversation_signal"];
  conversationId: string | null;
  groups: WorkspaceTicketGroup[];
  rested: boolean;
  settled: boolean;
  project?: string | null;
  projectId?: string | null;
  tickets: WorkItemTicketFacts[];
  recap?: string;
  recap_updated_at?: number | null;
};

export type WorkspaceRail = {
  items: WorkspaceRailItem[];
  settledItems: WorkspaceRailItem[];
  chiefGroups: WorkspaceTicketGroup[];
};

/** The server decides the rail's membership. The card orders its rows by the mark each row
 *  shows, newest activity first within a mark. */
export function workspaceAttentionGroups(cards: readonly WorkItemTicketFacts[]): WorkspaceTicketGroup[] {
  const sorted = [...cards].sort(workItemTicketOrder);
  return RAIL_MARK_PLACES.flatMap((key) => {
    const rows = sorted.filter((card) => railMarkPlace(card) === key);
    return rows.length ? [{ key, cards: rows }] : [];
  });
}

export function firstRailRows(rail: WorkspaceRail, count: number): WorkspaceRail {
  let left = count;
  const cut = (groups: WorkspaceTicketGroup[]) => groups.flatMap((group) => {
    const cards = group.cards.slice(0, left);
    left -= cards.length;
    return cards.length ? [{...group, cards}] : [];
  });
  return {...rail, chiefGroups: cut(rail.chiefGroups), items: rail.items.map((item) => ({...item, groups: cut(item.groups)}))};
}

/** Keep survivors in their presented order, then append arrivals and re-entries. */
export function stabilizeRailGroups(next: WorkspaceTicketGroup[], previous: WorkspaceTicketGroup[]): WorkspaceTicketGroup[] {
  return next.map((group) => {
    const byId = new Map(group.cards.map((card) => [card.id, card]));
    const survivors = (previous.find((old) => old.key === group.key)?.cards ?? [])
      .flatMap((card) => { const fresh = byId.get(card.id); byId.delete(card.id); return fresh ? [fresh] : []; });
    return {...group, cards: [...survivors, ...byId.values()]};
  });
}

export function stabilizeWorkspaceRail(next: WorkspaceRail, previous: WorkspaceRail): WorkspaceRail {
  const stabilize = (item: WorkspaceRailItem) => ({...item, groups: stabilizeRailGroups(item.groups,
    [...previous.items, ...previous.settledItems].find((old) => old.id === item.id)?.groups ?? [])});
  return {...next, chiefGroups: stabilizeRailGroups(next.chiefGroups, previous.chiefGroups),
    items: next.items.map(stabilize), settledItems: next.settledItems.map(stabilize)};
}

/** Refresh exact conversation facts without moving the currently presented rows. */
export function refreshWorkspaceRailSignals(current: WorkspaceRail, next: WorkspaceRail): WorkspaceRail {
  const items = [...next.items, ...next.settledItems];
  const tickets = new Map([...next.chiefGroups.flatMap((group) => group.cards),
    ...items.flatMap((item) => item.tickets)].map((ticket) => [ticket.id, ticket]));
  const heads = new Map(items.map((item) => [item.id, item]));
  const refreshTicket = (ticket: WorkItemTicketFacts): WorkItemTicketFacts => {
    const fresh = tickets.get(ticket.id);
    return fresh ? {...ticket, conversation_signal: fresh.conversation_signal,
      conversation_id: fresh.conversation_id, worker_setup: fresh.worker_setup} : {...ticket,conversation_signal:undefined};
  };
  const refreshGroups = (groups: WorkspaceTicketGroup[]) => groups.map((group) =>
    ({...group, cards: group.cards.map(refreshTicket)}));
  const refreshItems = (rows: WorkspaceRailItem[]) => rows.map((item) => {
    const fresh = heads.get(item.id);
    return {...item, ...(fresh ? {conversationSignal: fresh.conversationSignal,
      conversationId: fresh.conversationId} : {conversationSignal:undefined}), groups: refreshGroups(item.groups),
      tickets: item.tickets.map(refreshTicket)};
  });
  return {...current, chiefGroups: refreshGroups(current.chiefGroups),
    items: refreshItems(current.items), settledItems: refreshItems(current.settledItems)};
}

export function previewWorkLabel(seconds: number | null): string {
  if (seconds === null || seconds < 60) return "Working";
  return `Working for ${formatDuration(Math.floor(seconds / 60) * 60)}`;
}

/** State the stage and approval scope using the Ticket's saved workflow. */
export function workspaceWorkerStage(ticket: WorkItemTicketFacts): { current: string; approval: string } {
  const stage = ticket.stage_label;
  if (ticket.terminal || ticket.group === "done") return { current: "Done", approval: "" };
  if (!stage) return { current: "", approval: "" };
  const holder = ticket.ceiling_holder;
  const reviewer = holder?.kind === "owner" ? "User" : holder?.kind === "chief" ? "The Boss" : ticket.ceiling_holder_name ?? "Manager";
  if (ticket.group === "awaiting_approval" || ticket.group === "status_awaiting_approval")
    return { current: holder?.kind === "owner" ? `Needs User review at ${stage}` : `Needs Manager review at ${stage} · Reviewer ${reviewer}`, approval: "" };
  const limit = ticket.ceiling_label && ticket.ceiling === ticket.stage ? "this stage" : ticket.ceiling_label;
  const approval = ticket.ceiling === "done" ? "No further review" : limit ? `Review at ${limit} · Reviewer ${reviewer}` : "";
  let current: string;
  if (ticket.group === "blocked") current = `Blocked at ${stage}`;
  else if (ticket.group === "errored") current = `${ERRORED} at ${stage}`;
  else if (ticket.group === "awaiting_answer") current = `${ticket.stage_display?.label ?? USER_ANSWER} at ${stage}`;
  else if (ticket.group === "backlog") current = `Backlogged at ${stage}`;
  else if (ticket.group === "assigned") current = `Paired on ${stage}`;
  else if (ticket.conversation_signal?.working || ticket.agent_state === "working") current = `${ticket.stage_ownership === "paired" ? "Working with the User on" : "Working on"} ${stage}`;
  else if (ticket.conversation_signal?.running_command || ticket.agent_state === "running_command") current = `Running the command of ${stage}`;
  else if (ticket.worker_setup || ticket.agent_state === "setting_up") current = `At ${stage}`;
  else current = `At ${stage} · ${IDLE}`;
  return { current, approval };
}

/** A popover recap operates like any other recap: the real text, or nothing. */
export function workspaceListRecap(recap = ""): string {
  return recap.trim() ? recap : "";
}

export function buildWorkspaceRail(
  cards: readonly WorkspaceTicket[],
  managers: readonly WorkspaceRailManager[] = []
): WorkspaceRail {
  // Complete children come from each manager, never the currently open pane.
  const items = managers.map((item) => ({
    id: item.id,
    title: item.title,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    conversationSignal: item.conversation_signal,
    conversationId: item.conversation_id,
    groups: workspaceAttentionGroups(item.tickets),
    ...("recap" in item ? {recap:item.recap,recap_updated_at:item.recap_updated_at,
      project:item.project ?? null,projectId:item.project_id ?? null} : {}),
    tickets: [...item.tickets],
    settled: item.settled === true,
    rested: item.settled === true
  } satisfies WorkspaceRailItem));

  const chiefTickets = cards.filter((card) =>
    card.manager?.kind === "chief" ||
    (card.manager == null && card.manager_id == null)
  );
  return {
    items: items.filter((item) => !item.settled),
    settledItems: items.filter((item) => item.settled).sort((left, right) =>
      right.updatedAt - left.updatedAt || left.id.localeCompare(right.id)),
    chiefGroups: workspaceAttentionGroups(chiefTickets)
  };
}
