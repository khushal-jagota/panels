// @vitest-environment happy-dom
import { tabStorage } from "./support/tabStorage";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import ReviewCardOnStage from "./fixtures/ReviewCardOnStage.svelte";
import type { NavigationReviewItem } from "../src/lib/navigation/contracts";
import { liftTopLine, shownTopLine } from "../src/lib/stage/frame.svelte";

const conversation = {
  conversation_id: "c", address_id: "t_1", owner_kind: "ticket" as const, owner_id: "t_1",
  title: "Reply in review", waiting_since: 1, recap: "Two photos are missing.",
};
const items: NavigationReviewItem[] = [
  { review_item_type: "ticket", ticket_id: "t_1", title: "Reply in review", waiting_since: 1, recap: "Two photos are missing.", proposal: null, messages: [], ask: null },
  { review_item_type: "message", ...conversation, latest_sequence: 2, owner_read_through_sequence: 0 },
  { review_item_type: "ask", ...conversation, pending_ask: null, request_identity: "r" },
];

// Risk: the last card leaves inside an effect, as after a sent reply. The Stage's buttons then read
// the card before Review removes it, the page stops, and the reply box stays on screen.
// Risk: a recap that an agent writes while the owner reads takes another line, and the button under
// the pointer moves.
it("shows the newest page's line and one title with a recap that holds still, and gives the line back when the last card leaves", async () => {
  tabStorage(true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const under = createRawSnippet(() => ({ render: () => "<div>under</div>" }));
  const release = liftTopLine(under);
  for (const first of items) {
    const page = mount(ReviewCardOnStage, { target: document.body, props: { first } });
    flushSync();
    expect(document.querySelectorAll("[data-stage-top-line] [data-skip]"), first.review_item_type).toHaveLength(1);
    const heads = () => {
      flushSync();
      return [...document.querySelectorAll(".review-page-head")].map((head) => head.textContent!.replace(/\s+/g, " ").trim());
    };
    expect(heads(), first.review_item_type).toEqual(["Reply in review Two photos are missing."]);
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
    expect(document.querySelector("[data-final]"), first.review_item_type).not.toBeNull();
    expect(document.querySelector("[data-stage-top-line]")!.textContent).toContain("under");
    expect(document.querySelector("[data-skip]")).toBeNull();
    await unmount(page);
  }
  expect(shownTopLine()).toBe(under);
  release();
  expect(shownTopLine()).toBeNull();
});
