// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { focusVisibleGroups, setRailFocus } from "../src/lib/railFocus.svelte";
import { workspaceRailWash } from "../src/lib/workspaceRailWash";
import WorkspaceRailCard from "./fixtures/RailCardWithQueryClient.svelte";

const card = (id: string, group: string, message: boolean) => ({ id, group, conversation_signal: { message_for_owner: message } });
const groups = [
  { key: "dot", cards: [card("loud", "agent", true), card("answer", "awaiting_answer", false)] },
  { key: "paired", cards: [card("kept", "assigned", false)] },
  { key: "working", cards: [card("quiet", "agent", false), card("parked-working", "status_awaiting_approval", false)] },
  { key: "agent_review", cards: [card("only-quiet", "status_awaiting_approval", false)] },
];

it("filters sidebar rows for each Focus choice, including a Ticket with a message", () => {
  const shown = focusVisibleGroups(groups, 1);
  expect(shown.map(g => [g.key, g.cards.map(c => c.id)])).toEqual([["dot", ["loud", "answer"]], ["paired", ["kept"]]]);
  expect(focusVisibleGroups(groups, 2)).toBe(groups);
  expect(focusVisibleGroups(groups, 0)).toEqual([]);
});

it("reads legacy and new preferences and persists each step of the loop", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  for (const [current, next] of [[2, 0], [0, 1], [1, 2]]) {
    vi.resetModules();
    const { railFocus, cycleRailFocus, RAIL_FOCUS_CHOICES } = await import("../src/lib/railFocus.svelte");
    expect(RAIL_FOCUS_CHOICES[railFocus.setting]).toBe(["Managers only", "Focus", "All"][current]);
    cycleRailFocus();
    expect(railFocus.setting).toBe(next);
    expect(storage.get("panels.rail-focus")).toBe(String(2 - next));
  }
});

// Each press built every picture again, and each card measured the page after the card before it had
// changed it. One press then laid out the page 50 times and took half a second in a full sidebar.
it("keeps each card's picture through a change, and measures no card again", async () => {
  let reads = 0;
  for (const [name, size] of [["clientWidth", 300], ["offsetWidth", 90], ["offsetHeight", 20]] as const) {
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(() => { reads += 1; return size; });
  }
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => { reads += 1; return new DOMRect(0, 0, 300, 24); });
  const styles = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((node) => { reads += 1; return styles(node); });
  // Every movement ends at once, and no picture loads.
  vi.spyOn(Element.prototype, "animate").mockImplementation(() => {
    const animation = { finished: new Promise(() => undefined), cancel() {}, onfinish: null as (() => void) | null };
    queueMicrotask(() => animation.onfinish?.());
    return animation as unknown as Animation;
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  Object.defineProperty(document, "fonts", { configurable: true, value: { ready: new Promise(() => undefined) } });

  const rows = groups.map((group) => ({ ...group, cards: group.cards.map((row) => ({ ...row, title: row.id })) }));
  const cards = ["first", "second", "third"].map((id) => mount(WorkspaceRailCard, { target: document.body, props: { card: {
    id, colour: "colour-1", href: "#", ticketHref: () => "#", title: id, selected: false, selectedTicketId: null, groups: rows,
    onSelect() {}, onTicket() {}, onHover() {}, onWorkerHover() {}, onLeave() {},
  } as never } }));
  const changeThroughAll = async () => {
    for (const setting of [0, 1, 2, 1, 0, 2] as const) {
      setRailFocus(setting);
      flushSync();
      await new Promise((done) => setTimeout(done));
    }
  };
  const pictures = () => [...document.querySelectorAll(".dye")];

  // Each mode is measured one time.
  await changeThroughAll();
  expect(reads).toBeGreaterThan(0);
  const drawn = pictures();
  expect(drawn).toHaveLength(3);
  reads = 0;
  await changeThroughAll();
  expect(reads).toBe(0);
  expect(pictures().every((picture, index) => picture === drawn[index])).toBe(true);
  for (const card of cards) void unmount(card);
});

// The wash searched the sidebar in each frame of a hover, and the pictures on the cards made each search slow.
it("marks an open row that arrives later, and searches the sidebar only after a row came or went", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let frame: (() => void) | undefined;
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => { frame = work; return 1; });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 300, 24)] as unknown as DOMRectList);
  const nextFrame = async () => { await new Promise((done) => setTimeout(done)); const work = frame; frame = undefined; work?.(); };
  const root = document.createElement("div");
  root.innerHTML = '<div class="manager-card"></div>';
  document.body.append(root);
  const wash = workspaceRailWash(root), card = root.firstElementChild!;
  await nextFrame();
  card.insertAdjacentHTML("beforeend", '<a class="worker-row" href="#a" aria-current="page"></a>');
  await nextFrame();
  expect(card.querySelector<HTMLElement>(".rail-wash--item")!.hidden).toBe(false);
  await nextFrame();
  const search = vi.spyOn(root, "querySelectorAll");
  card.querySelector(".worker-row")!.classList.add("lit");
  await nextFrame();
  expect(search).not.toHaveBeenCalled();
  wash.destroy();
  root.remove();
});
