import { writable } from "svelte/store";
import type { NavigationPresentation } from "./navigation/presentation";
import type { ViewOwner } from "./navigation/contracts";
import { ticketsCardGroupOpen } from "./ticketsCard";

/** The Tickets in each group that needs the User. */
type UserGroups = Record<string, string[]>;
type Presentation = NavigationPresentation | null | undefined;

const pageOfOwner = ({ kind, id }: ViewOwner) => kind === "chief" ? "chief" : `${kind}:${id}`;

export type GroupVisit = {
  opened?: Record<string, boolean>;
  starts?: Record<string, number>;
  tops?: Record<string, number>;
  seen?: UserGroups;
};

// A file or phone layer shares the visit underneath it. A new link starts another visit.
type Visit = { page: string; id: string; groups: GroupVisit };
const visits = new Map<string, Visit>();
let current: Visit | undefined;

export const groupVisitId = writable<string>();

export function changedGroupVisit(): boolean {
  const stamp = history.state?.groupVisit;
  return !!current && stamp !== current.id && visits.get(stamp)?.page === current.page;
}

export function visitGroups(page: string): void {
  if (page !== "chief" && !page.startsWith("manager:")) { current = undefined; return; }
  const stamp = history.state?.groupVisit;
  const saved = visits.get(stamp);
  if (saved?.page === page) current = saved;
  else if (current?.page !== page) {
    // History survives a reload, but choices live only in this document.
    const id = `${performance.timeOrigin}:${visits.size}`;
    current = { page, id, groups: {} };
    visits.set(id, current);
  }
  groupVisitId.set(current.id);
  if (stamp !== current.id) history.replaceState({ ...history.state, groupVisit: current.id }, "");
}

export function groupsOn(page: string): GroupVisit | undefined {
  return current?.page === page ? current.groups : undefined;
}

export function groupVisit(owner: ViewOwner): GroupVisit {
  return groupsOn(pageOfOwner(owner)) ?? {};
}

function userGroups(view: Presentation, { kind, id }: ViewOwner): UserGroups {
  const groups: UserGroups = {};
  for (const ticket of view?.ticketsByParent.get(`${kind}:${id}`) ?? [])
    if (ticketsCardGroupOpen(ticket.group, {})) (groups[ticket.group] ??= []).push(ticket.id);
  return groups;
}

export function seeUserGroups(view: Presentation, owner: ViewOwner, visit: GroupVisit): void {
  visit.seen = userGroups(view, owner);
}

/** The groups that need the User and hold no Ticket that was there when the person left. */
export function userGroupsSinceLeft(view: Presentation, owner: ViewOwner, visit: GroupVisit): string[] {
  const left = visit.seen;
  if (!left) return [];
  return Object.entries(userGroups(view, owner))
    .filter(([key, tickets]) => !tickets.some((id) => left[key]?.includes(id))).map(([key]) => key);
}

/** The groups that the person opened or closed. A new group that needs the User opens as on a first visit. */
export function groupsLeft(view: Presentation, owner: ViewOwner, visit: GroupVisit): Record<string, boolean> {
  const chosen = visit.opened;
  const since = userGroupsSinceLeft(view, owner, visit);
  return Object.fromEntries(Object.entries(chosen ?? {}).filter(([key]) => !since.includes(key)));
}
