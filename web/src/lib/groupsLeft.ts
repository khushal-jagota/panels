import { choicesOn } from "./keptPage.svelte";
import type { NavigationPresentation } from "./navigation/presentation";
import type { ViewOwner } from "./navigation/contracts";
import { ticketsCardGroupOpen } from "./ticketsCard";

/** The Tickets in each group that needs the User. */
type UserGroups = Record<string, string[]>;
type Presentation = NavigationPresentation | null | undefined;

const pageOfOwner = ({ kind, id }: ViewOwner) => kind === "chief" ? "chief" : `${kind}:${id}`;

function userGroups(view: Presentation, { kind, id }: ViewOwner): UserGroups {
  const groups: UserGroups = {};
  for (const ticket of view?.ticketsByParent.get(`${kind}:${id}`) ?? [])
    if (ticketsCardGroupOpen(ticket.group, {})) (groups[ticket.group] ??= []).push(ticket.id);
  return groups;
}

export function seeUserGroups(view: Presentation, owner: ViewOwner): void {
  choicesOn(pageOfOwner(owner)).set("user-groups", userGroups(view, owner));
}

/** The groups that need the User and hold no Ticket that was there when the person left. */
export function userGroupsSinceLeft(view: Presentation, owner: ViewOwner): string[] {
  const left = choicesOn(pageOfOwner(owner)).get("user-groups") as UserGroups | undefined;
  if (!left) return [];
  return Object.entries(userGroups(view, owner))
    .filter(([key, tickets]) => !tickets.some((id) => left[key]?.includes(id))).map(([key]) => key);
}

/** The groups that the person opened or closed. A new group that needs the User opens as on a first visit. */
export function groupsLeft(view: Presentation, owner: ViewOwner): Record<string, boolean> {
  const chosen = choicesOn(pageOfOwner(owner)).get("groups") as Record<string, boolean> | undefined;
  const since = userGroupsSinceLeft(view, owner);
  return Object.fromEntries(Object.entries(chosen ?? {}).filter(([key]) => !since.includes(key)));
}
