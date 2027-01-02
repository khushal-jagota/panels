// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { visitGroups } from "../src/lib/groupsLeft";
import type { ViewFrame, ViewRequest, ViewWindow, ViewWindowRequest } from "../src/lib/navigation/contracts";
import { viewWindow } from "../src/lib/navigation/views/owner";
import { readPage } from "../src/lib/pageReads";
import ManagerChildrenInApp from "./fixtures/ManagerChildrenInApp.svelte";
import { authority, continuity } from "./support/navigation/fixtures";

const server = vi.hoisted(() => ({ totals: {} as Record<string, number>, firstTicket: 0, working: [] as { id: string; parent_id: string; group: string }[], publish: () => {}, held: false }));
vi.mock("../src/lib/navigation/views/transport", () => ({
  createViewTransport: () => ({
    connect(request: ViewRequest, callbacks: { frame: (frame: ViewFrame) => void }) {
      server.publish = () => callbacks.frame(answer(request));
      queueMicrotask(() => { if (!server.held) callbacks.frame(answer(request)); });
      return () => {};
    },
  }),
}));

const groupOf = (request: ViewWindowRequest) => request.child_filter === "active" ? request.group : request.child_filter;
/** The rows that the server sends: from the start that was asked, as many as were asked. It repeats the request with its fields in another order. */
function answered({ owner, ...asked }: ViewWindowRequest): ViewWindow {
  const request: ViewWindowRequest = { ...asked, owner: owner && { id: owner.id, kind: owner.kind } };
  const total = request.section === "children" ? server.totals[groupOf(request)] ?? 0 : 0;
  const first = request.start ?? 0;
  const count = Math.min(request.limit, total - first);
  return { window_id: JSON.stringify([request.section, request.owner, groupOf(request)]), request, total, first_position: count > 0 ? first : 0,
    members: Array.from({ length: Math.max(0, count) }, (_, index) => ({ kind: "ticket" as const, id: `${groupOf(request)}-${server.firstTicket + first + index}` })),
    previous: null, next: null, forward_overlap: null, backward_overlap: null };
}
let revision = 0;
function answer(request: ViewRequest): ViewFrame {
  const windows = request.windows.map(answered);
  const records = windows.flatMap((window) => window.members.map(({ id }) => ({ kind: "ticket", id, value: {
    title: id, group: groupOf(window.request), stage: "s", awaiting_approval: groupOf(window.request) === "awaiting_approval",
    awaiting_agent_approval: groupOf(window.request) === "status_awaiting_approval", agent_state: groupOf(window.request) === "agent" ? "setting_up" : "idle", ceiling_holder: { kind: "owner", id: "owner" }, conversation_id: null,
    manager_kind: "manager", manager_id: "m", project_id: null, created_at: 1, updated_at: 1 } })));
  return { event: "snapshot", wire_version: 3, projection_version: 8, view_id: `view-${request.scope_generation}`, scope_generation: request.scope_generation,
    ordering_generation: "o", coverage: { ...continuity, revision: String(++revision) }, content_version: String(revision), mode: "current", authority: authority(),
    content: { records, windows, counts: { running_conversations: 0, out_claims: 0, review: 0, unread: 0, settled: 0 }, working_tickets: server.working.map(ticket => ({ ...ticket, parent_kind: "manager", machine_id: "home", locale: "vps" })) } } as unknown as ViewFrame;
}

it("lets the reader reach every Worker of an open group while Settled takes a share of the rows, keeps each group as it was left, and sees the sidebar's mark on each heading, with the rows of Done after an early read", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  visitGroups("manager:m");
  server.totals = { agent: 30, backlogged: 50, done: 60 };
  const target = document.body.appendChild(document.createElement("div"));
  const app = mount(ManagerChildrenInApp, { target });
  const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Promise.resolve(); flushSync(); } };
  const list = () => Object.fromEntries(["agent", "backlog", "done"].map((key) => {
    const group = target.querySelector(`[data-workspace-group="${key}"]`)!;
    return [key, [group.querySelectorAll("[data-ticket-id]").length, group.querySelector("[data-long-list]") ? "scrolls" : "whole"]];
  }));
  const settled = (limit: number) => app.owner().setDemand("rail", { windows: [viewWindow("rail_parents", null, { limit: 60 }), ...(limit ? [viewWindow("settled", null, { limit })] : [])] });
  try {
    settled(0);
    await settle();
    const heading = target.querySelector('[data-workspace-group="agent"] .group-head')!;
    const still = () => heading.querySelector(".rail-mark--still") !== null;
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    server.working = [{ id: "agent-0", parent_id: "m", group: "agent" }];
    server.publish();
    await settle();
    expect(still()).toBe(false);
    server.working = [{ id: "agent-0", parent_id: "m", group: "blocked" }, { id: "other", parent_id: "other", group: "agent" }];
    server.publish();
    await settle();
    expect(still()).toBe(true);
    for (const head of target.querySelectorAll<HTMLButtonElement>('.group-head[aria-expanded="false"]')) head.click();
    await settle();
    const whole = { agent: [30, "whole"], backlog: [50, "whole"], done: [60, "whole"] };
    expect(list()).toEqual(whole);

    settled(60);
    await settle();
    expect(list()).toEqual({ agent: [30, "whole"], backlog: [43, "scrolls"], done: [43, "scrolls"] });

    // A new Worker arrives before its row does. The group must not change its shape for that moment.
    server.totals.agent = 31;
    server.publish();
    flushSync();
    expect(list().agent).toEqual([30, "whole"]);
    await settle();
    expect(list().agent).toEqual([31, "whole"]);

    settled(0);
    await settle();
    expect(list()).toEqual({ ...whole, agent: [31, "whole"] });

    const open = () => [...target.querySelectorAll('.group-head[aria-expanded="true"]')].map((head) => head.closest("[data-workspace-group]")!.getAttribute("data-workspace-group"));
    const press = (key: string) => target.querySelector<HTMLButtonElement>(`[data-workspace-group="${key}"] .group-head`)!.click();
    const leaveAndReturn = async (meanwhile = () => {}) => {
      await settle();
      app.show(false);
      await settle();
      // The sidebar still reads the Tickets that need the User.
      app.owner().setDemand("sidebar", { windows: [viewWindow("children", { kind: "manager", id: "m" }, { child_filter: "active", group: "awaiting_approval", limit: 60 })] });
      meanwhile();
      server.publish();
      await settle();
      app.show(true);
      await settle();
    };
    press("agent");
    await leaveAndReturn(() => { server.totals.awaiting_approval = 1; });
    expect(open()).toEqual(["awaiting_approval", "backlog", "done"]);
    press("awaiting_approval");
    await leaveAndReturn();
    expect(open()).toEqual(["backlog", "done"]);
    // The Ticket that the User closed the group on is gone, and another one needs the User.
    await leaveAndReturn(() => { server.firstTicket = 100; });
    expect(open()).toEqual(["awaiting_approval", "backlog", "done"]);

    const states = ["awaiting_approval", "awaiting_answer", "assigned", "errored", "status_awaiting_approval", "agent"];
    server.totals = Object.fromEntries(states.map((key) => [key, 1]));
    server.publish();
    await settle();
    for (const head of target.querySelectorAll<HTMLButtonElement>('.group-head[aria-expanded="false"]')) head.click();
    await settle();
    /** The drawing and the class that gives its color. */
    const drawing = (part: Element) => [part.querySelector("svg")?.innerHTML, part.querySelector('[class*="rail-mark-icon--"]')?.className.match(/rail-mark-icon--\w+/)?.[0],
      part.querySelector(".stage-mark")?.className.match(/stage-mark--[\w-]+/)?.[0]];
    const marks = (part: string) => Object.fromEntries(states.map((key) => [key, drawing(target.querySelector(`[data-workspace-group="${key}"] ${part}`)!)]));
    const rows = marks("[data-ticket-id] .page-slot");
    expect(new Set(Object.values(rows).map(String)).size).toBe(states.length);
    expect(marks(".group-head .page-slot")).toEqual(rows);
  } finally {
    await unmount(app);
    target.remove();
  }
  await stopsTheReadWhenTheListTakesOver();
  await keepsDoneWhenAReadStartsBesideTheList();
});

/** The list of one Manager, with Done closed, and the early read that a press on its name starts. */
async function pageWithDone(id: string) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  server.totals = { done: 60 };
  server.working = [];
  server.held = false;
  // The early read also starts reads of the page from the server. There is none here.
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const target = document.body.appendChild(document.createElement("div"));
  const app = mount(ManagerChildrenInApp, { target, props: { id } });
  const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Promise.resolve(); flushSync(); } };
  await settle();
  return {
    app, settle,
    press: () => readPage({ markedTicketId: null, openManagerId: id, chiefMarked: false }, app.app()),
    openDone: () => target.querySelector<HTMLButtonElement>('[data-workspace-group="done"] .group-head')!.click(),
    doneRows: () => target.querySelectorAll('[data-workspace-group="done"] [data-ticket-id]').length,
    asked: () => app.owner().getRequest().windows.filter((window: ViewWindowRequest) => window.section === "children" && window.owner?.id === id),
    close: async () => { await unmount(app); target.remove(); },
  };
}

// A Worker waits for the User now, and the server did not send its row yet. An early read is then still open.
const somethingNew = () => { server.held = true; server.totals.assigned = 5; server.publish(); };
const answerNow = () => { server.held = false; server.publish(); };

async function stopsTheReadWhenTheListTakesOver() {
  const page = await pageWithDone("takes-over");
  try {
    page.app.show(false);
    somethingNew();
    await page.settle();
    page.press();
    page.app.show(true);
    await page.settle();
    server.totals.awaiting_answer = 2;
    answerNow();
    await page.settle();
    page.openDone();
    await page.settle();
    expect(page.doneRows()).toBe(60);
    // Nothing of the early read stays when the page goes.
    page.app.show(false);
    await page.settle();
    expect(page.asked()).toEqual([]);
  } finally { await page.close(); }
}

async function keepsDoneWhenAReadStartsBesideTheList() {
  const page = await pageWithDone("on-screen");
  try {
    somethingNew();
    await page.settle();
    page.press();
    answerNow();
    await page.settle();
    page.openDone();
    await page.settle();
    expect(page.doneRows()).toBe(60);
  } finally { await page.close(); }
}
