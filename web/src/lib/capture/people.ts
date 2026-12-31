import type { CaptureWorker } from "../../../../desktop/src/bridge";
import { CHIEF_LABEL } from "../../../../server/shared/identity.ts";
import type { AvatarsResponse } from "../../../../server/managers/contracts";
import { shownAvatar, type StaffOwner } from "../avatars/avatars.svelte";
import type { NavigationPresentation, NavigationTicket } from "../navigation/presentation";
import type { WorkspaceSelection } from "../workspaceAddress";
import type { WorkspaceRail, WorkspaceTicketGroup } from "../workspaceRail";
import { buildWorkspaceRail } from "../workspaceRail";

let shown: WorkspaceRail | null = null;
/** The sidebar holds its rows still under the pointer, so its own order is the one to follow. */
export function followRail(rail: WorkspaceRail): void { shown = rail; }

export type CaptureStaff = Pick<NavigationPresentation, "chief" | "managers" | "settledManagers" | "tickets">;

/** The Boss, each Manager, and the Workers under their Manager, in the order of the sidebar. */
export function capturePeople(staff: CaptureStaff | null, open: WorkspaceSelection | null, avatars?: AvatarsResponse, rail = shown): CaptureWorker[] {
  if (!staff) return [];
  const all = buildWorkspaceRail(staff.tickets, [...staff.managers, ...staff.settledManagers]);
  const place = new Map<string, number>();
  const note = (id: string) => { if (!place.has(id)) place.set(id, place.size); };
  const noteRows = (groups: readonly WorkspaceTicketGroup[] = []) => { for (const group of groups) for (const card of group.cards) note(card.id); };
  for (const order of [rail, all]) {
    noteRows(order?.chiefGroups);
    for (const item of [...order?.items ?? [], ...order?.settledItems ?? []]) { note(item.id); noteRows(item.groups); }
  }
  const inOrder = <Row extends { id: string }>(rows: Row[]) => rows.sort((a, b) => place.get(a.id)! - place.get(b.id)!);

  const people: CaptureWorker[] = [];
  const isOpen = (kind: string, id: string) => open?.kind === kind && (kind === "chief" || "id" in open && open.id === id);
  const head = (owner: StaffOwner, id: string, title: string, conversation: string | null) => people.push({
    id, kind: owner.kind, title, conversation, manager: "", current: isOpen(owner.kind, id), look: shownAvatar(avatars, owner) ?? undefined,
  });
  const workers = (groups: readonly WorkspaceTicketGroup[], manager: string) => {
    const rows = groups.flatMap(group => group.cards) as NavigationTicket[];
    for (const row of inOrder(rows)) if (!row.terminal && !row.integrity_error && row.conversation_id !== undefined)
      people.push({ id: row.id, kind: "ticket", title: row.title, conversation: row.conversation_id, manager, current: isOpen("ticket", row.id) });
  };
  const boss = staff.chief?.label ?? CHIEF_LABEL;
  if (staff.chief) head({ kind: "chief" }, "chief", boss, staff.chief.conversation_id);
  workers(all.chiefGroups, boss);
  const archived = new Set(staff.managers.filter(manager => manager.archived_at != null).map(manager => manager.id));
  for (const item of [...inOrder(all.items), ...inOrder(all.settledItems)]) {
    if (!archived.has(item.id)) head({ kind: "manager", id: item.id }, item.id, item.title, item.conversationId);
    workers(item.groups, item.title);
  }
  const chosen = people.find(person => person.current) ?? people[0];
  if (chosen) chosen.current = true;
  return people;
}
