// @vitest-environment happy-dom
import { tabStorage } from "./support/tabStorage";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import ReviewCardOnStage from "./fixtures/ReviewCardOnStage.svelte";
import type { NavigationReviewPageItem } from "../src/lib/navigation/contracts";
import { newOnPage, slidesIn, stopMissedPresses } from "../src/lib/review/pressAim";
import { liftTopLine, shownTopLine } from "../src/lib/stage/frame.svelte";

const page = { review_item_type: "page" as const, title: "Reply in review", waiting_since: 1, recap: "Two photos are missing.", parts: [] };
const items: NavigationReviewPageItem[] = [
  { ...page, owner_kind: "ticket", owner_id: "t_1", conversation_id: null },
  { ...page, owner_kind: "manager", owner_id: "m_1", conversation_id: "c" },
];

// Risk: the last card leaves inside an effect, as after a sent reply. The Stage's buttons then read
// the card before Review removes it, the page stops, and the reply box stays on screen.
// Risk: a recap that an agent writes while the owner reads takes another line, and the button under
// the pointer moves.
// Risk: a press that was meant for the last card, or for a button that slid away, decides.
it("shows the newest page's line and one title with a recap that holds still, gives the line back when the last card leaves, and stops a press on a button that nobody aimed at", async () => {
  tabStorage(true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const under = createRawSnippet(() => ({ render: () => "<div>under</div>" }));
  const release = liftTopLine(under);
  for (const first of items) {
    const page = mount(ReviewCardOnStage, { target: document.body, props: { first } });
    flushSync();
    expect(document.querySelectorAll("[data-stage-top-line] [data-skip]"), first.owner_kind).toHaveLength(1);
    const heads = () => {
      flushSync();
      return [...document.querySelectorAll(".review-page-head")].map((head) => head.textContent!.replace(/\s+/g, " ").trim());
    };
    expect(heads(), first.owner_kind).toEqual(["Reply in review Two photos are missing."]);
    page.writeRecap("All photos are here.");
    expect(heads()).toEqual(["Reply in review Two photos are missing."]);
    page.showPart(undefined);
    expect(heads()).toEqual(["Reply in review Two photos are missing."]);
    page.showPart("second");
    expect(heads()).toEqual(["Reply in review All photos are here."]);
    page.writeRecap(" ");
    page.showPart("third");
    expect(heads()).toEqual(["Reply in review"]);
    page.finish();
    flushSync();
    expect(document.querySelector("[data-final]"), first.owner_kind).not.toBeNull();
    expect(document.querySelector("[data-stage-top-line]")!.textContent).toContain("under");
    expect(document.querySelector("[data-skip]")).toBeNull();
    await unmount(page);
  }
  expect(shownTopLine()).toBe(under);
  release();
  expect(shownTopLine()).toBeNull();

  let now = 1_000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  document.body.innerHTML = '<div><button id="record"></button><button id="approve"></button></div>';
  const [record, approve] = document.querySelectorAll<HTMLElement>("button");
  record!.getBoundingClientRect = () => new DOMRect(0, 0, 40, 40);
  approve!.getBoundingClientRect = () => new DOMRect(0, 60, 40, 40);
  const pressed: string[] = [];
  for (const button of [record!, approve!]) button.addEventListener("click", () => pressed.push(button.id));
  const stop = stopMissedPresses(() => true);
  const mouseTo = (at: number, onto: HTMLElement, clientX: number): void => {
    const event = new PointerEvent("pointermove", { bubbles: true, clientX, clientY: 80, pointerType: "mouse" });
    Object.defineProperty(event, "timeStamp", { value: at });
    onto.dispatchEvent(event);
  };
  const press = (at: number, down: HTMLElement, up = down, pointerType = "touch"): boolean => {
    now = at;
    pressed.length = 0;
    const place = { bubbles: true, pointerType, clientX: 20, clientY: down === record ? 20 : 80 };
    const event = new PointerEvent("pointerdown", place);
    Object.defineProperty(event, "timeStamp", { value: at });
    down.dispatchEvent(event);
    up.dispatchEvent(new MouseEvent("click", { ...place, detail: 1 }));
    return pressed.length === 1;
  };
  newOnPage();
  expect(press(1_100, approve!), "too early to have seen the card").toBe(false);
  expect(press(1_160, approve!)).toBe(true);
  expect(press(1_170, record!, approve!), "a finger that lifts on another button").toBe(false);
  slidesIn(document.querySelector("div")!, { y: 200 });
  expect(press(1_350, approve!), "the button above slid over this point").toBe(false);
  expect(press(1_360, record!), "nothing slid over this point").toBe(true);
  expect(press(1_800, approve!), "the slide is long over").toBe(true);
  now = 2_000;
  slidesIn(document.querySelector("div")!, { y: 200 });
  mouseTo(2_100, record!, 20);
  mouseTo(2_190, approve!, 21);
  expect(press(2_200, approve!, approve!, "mouse"), "the mouse went to the other button").toBe(false);
  mouseTo(2_210, approve!, 40);
  expect(press(2_220, approve!, approve!, "mouse"), "the mouse went to this button").toBe(true);
  now = 3_000;
  const sendBack = record!;
  sendBack.getBoundingClientRect = () => new DOMRect(-60, 60, 40, 40);
  newOnPage();
  slidesIn(document.querySelector("div")!, { x: 600 });
  mouseTo(3_080, document.body, 10);
  expect(press(3_170, approve!, approve!, "mouse"), "Send back crossed a stationary pointer").toBe(false);
  mouseTo(3_180, sendBack, 20);
  expect(press(3_200, approve!, approve!, "mouse"), "Approve replaced Send back under the mouse").toBe(false);
  expect(press(3_260, approve!), "a tap aimed at Send back just before the slide ended").toBe(false);
  expect(press(3_600, approve!), "Approve is clear to press").toBe(true);
  stop();
  clock.mockRestore();
});
