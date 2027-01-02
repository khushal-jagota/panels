import type { QueryKey } from "@tanstack/svelte-query";
import { get } from "svelte/store";
import { shownConnection } from "./connectionSign";
import { installedOnPhone } from "./phone/isInstalled";
import { queries } from "./queryCatalogue";
import { queryClient } from "./queryClient";
import { holderPageQuery } from "./pageKit/holderEditing";
import { cachedImport, importSettled } from "./lazyViews";
import { navigationWindow } from "./navigation/presentation";
import { PAGE_AHEAD_DEMAND } from "./navigation/views/owner";
import type { NavigationApplication } from "./navigation/application.svelte";
import type { ViewOwner, ViewWindowRequest } from "./navigation/contracts";
import { groupVisit, groupsLeft, type GroupVisit } from "./groupsLeft";
import { LIST_WINDOW_ROWS, TICKETS_CARD_ACTIVE_GROUPS, ticketsCardGroupOpen, ticketsCardWindow } from "./ticketsCard";
import type { WorkItemTicketGroupKey } from "./workItemPresentation";
import { whatTheAddressOpens, type WorkspaceAddress, type WorkspaceOpening } from "./workspaceAddress";

export const ticketView = () => cachedImport("./TicketRoute.svelte", () => import("../routes/TicketRoute.svelte"));
export const calendarView = () => cachedImport("./CalendarPage.svelte", () => import("../components/calendar/CalendarPage.svelte"));
export const settingsView = () => cachedImport("./SettingsRoute.svelte", () => import("../routes/SettingsRoute.svelte"));
export const reviewView = () => cachedImport("./ReviewRoute.svelte", () => import("../routes/ReviewRoute.svelte"));
export const previewView = () => cachedImport("./FilePreviewRoute.svelte", () => import("../routes/FilePreviewRoute.svelte"));
export const changesView = () => cachedImport("./WhatHasChangedRoute.svelte", () => import("../routes/WhatHasChangedRoute.svelte"));
export const managerView = () => cachedImport("../components/ManagerWorkspace.svelte", () => import("../components/ManagerWorkspace.svelte"));

export function pageOf(address: WorkspaceAddress): string {
  const opening = whatTheAddressOpens(address);
  if (opening.markedTicketId) return `ticket:${opening.markedTicketId}`;
  if (opening.openManagerId) return `manager:${opening.openManagerId}`;
  return opening.chiefMarked ? "chief" : "none";
}

export type PageReads = {
  ready: boolean;
  /** Settles when everything is here. It never rejects: a failed read is the page's to show. */
  done: Promise<void>;
  cancel: () => void;
};

type Read = { queryKey: QueryKey; queryFn?: unknown; staleTime?: unknown };
const AHEAD_DEMAND = PAGE_AHEAD_DEMAND;

function has(options: Read): boolean {
  return queryClient.getQueryData(options.queryKey) !== undefined;
}
function fetched(options: Read): Promise<unknown> {
  const kept = typeof options.staleTime === "number" ? options.staleTime : 0;
  return queryClient.prefetchQuery({ ...(options as Parameters<typeof queryClient.prefetchQuery>[0]), staleTime: Math.max(10_000, kept) });
}
/** The closed Artifacts row. No page waits for it: its number comes in a place that is already there. */
function warmArtifacts(kind: "ticket" | "manager", id: string): void {
  void fetched(queries.artifactCatalogSummary(kind, id));
  void fetched(queries.artifactCatalogCount(kind, id));
}

function ticketsCardWindows(navigation: NavigationApplication, owner: ViewOwner, effective = navigation.selectors.effective, ahead = false, visit: GroupVisit = groupVisit(owner)): { ready: boolean; next: ViewWindowRequest[] } {
  const view = effective ? navigation.presentationFor(effective) : undefined;
  const chosen = groupsLeft(view, owner, visit);
  const starts = visit.starts ?? {};
  const groups: { key: WorkItemTicketGroupKey; filter: ViewWindowRequest["child_filter"]; group: ViewWindowRequest["group"] }[] = [
    ...TICKETS_CARD_ACTIVE_GROUPS.map(({ key }) => ({ key, filter: "active" as const, group: key })),
    { key: "backlog", filter: "backlogged", group: "all" }, { key: "done", filter: "done", group: "all" }];
  const windows = groups.map((group) => ({ ...group, window: navigationWindow(view, "children", owner, group.filter, group.group) }));
  const answered = windows.every(({ key, window }) => window !== undefined
    && (!ticketsCardGroupOpen(key, chosen) || window.total === 0 || window.request.limit > 0));
  return { ready: answered, next: windows.map(({ key, window }) => ticketsCardWindow(owner, key, ahead ? LIST_WINDOW_ROWS : window?.total ?? 0, ticketsCardGroupOpen(key, chosen), starts[key])) };
}

const settled = (): PageReads => ({ ready: true, done: Promise.resolve(), cancel: () => {} });

let stopAhead = () => {};

/** A pause can warm the page, but only opening it can change the live list. */
export function warmManagerPage(navigation: NavigationApplication | undefined, owner: ViewOwner): void {
  readPage({ markedTicketId: null, openManagerId: owner.kind === "manager" ? owner.id : null, chiefMarked: owner.kind === "chief" }, undefined);
  if (!navigation) return;
  const windows = ticketsCardWindows(navigation, owner, navigation.selectors.effective, true, {});
  if (!windows.ready) void navigation.owner.readAhead(windows.next).catch(() => {});
}

export function firstTicketsView(navigation: NavigationApplication, owner: ViewOwner, visit = groupVisit(owner)) {
  const live = navigation.selectors.effective;
  if (ticketsCardWindows(navigation, owner, live, false, visit).ready) return live;
  const ahead = navigation.owner.aheadView();
  return ahead && ticketsCardWindows(navigation, owner, ahead, false, visit).ready ? ahead : undefined;
}

function ticketsCardRead(navigation: NavigationApplication | undefined, owner: ViewOwner, visit = groupVisit(owner)): PageReads {
  if (!navigation || firstTicketsView(navigation, owner, visit)) return settled();
  // Without a server, the list never comes. The app on a phone then shows the rest of the saved page.
  if (installedOnPhone() && get(shownConnection) !== "connected") return settled();
  stopAhead();
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    let asked = "";
    let finished = false;
    const unsubscribe = navigation.owner.subscribe(() => {
      if (finished) return;
      const windows = ticketsCardWindows(navigation, owner, undefined, false, visit);
      if (windows.ready) { finished = true; queueMicrotask(unsubscribe); resolve(); return; }
      const key = JSON.stringify(windows.next);
      if (key === asked) return;
      asked = key;
      navigation.owner.setDemand(AHEAD_DEMAND, { windows: windows.next });
    });
    stop = () => { if (!finished) { finished = true; unsubscribe(); resolve(); } };
    stopAhead = stop;
  });
  return { ready: false, done, cancel: () => stop() };
}

export function releasePageAhead(navigation: NavigationApplication | undefined): void {
  stopAhead();
  navigation?.owner.setDemand(AHEAD_DEMAND, undefined);
}

export function readPage(opening: Pick<WorkspaceOpening, "markedTicketId" | "openManagerId" | "chiefMarked">, navigation: NavigationApplication | undefined, visit?: GroupVisit): PageReads {
  const reads: Read[] = [];
  const waits: PageReads[] = [];
  const module = (load: () => Promise<unknown>, key: string) => {
    void load();
    waits.push({ ready: importSettled(key), done: load().then(() => undefined, () => undefined), cancel: () => {} });
  };
  if (opening.markedTicketId) {
    const id = opening.markedTicketId;
    module(ticketView, "./TicketRoute.svelte");
    reads.push(queries.workspaceTicket(id));
    // Warm the composer without holding the stage behind it.
    void fetched(queries.ticketConversationStartValues(id));
    warmArtifacts("ticket", id);
  } else if (opening.openManagerId) {
    const id = opening.openManagerId;
    module(managerView, "../components/ManagerWorkspace.svelte");
    reads.push(queries.managerWorkspaceContent(id), holderPageQuery({ kind: "manager", id }),
      queries.managerConversationStartValues(id), queries.backends());
    warmArtifacts("manager", id);
    waits.push(ticketsCardRead(navigation, { kind: "manager", id }, visit));
  } else if (opening.chiefMarked) {
    reads.push(queries.chiefSettings(), holderPageQuery({ kind: "chief", id: "chief" }), queries.chiefConversationStartValues(), queries.backends());
    waits.push(ticketsCardRead(navigation, { kind: "chief", id: "chief" }, visit));
  }
  const ready = reads.every(has) && waits.every((wait) => wait.ready);
  const done = Promise.all([...reads.map(fetched), ...waits.map((wait) => wait.done)]).then(() => undefined, () => undefined);
  return { ready, done, cancel: () => waits.forEach((wait) => wait.cancel()) };
}
