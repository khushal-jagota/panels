// @vitest-environment happy-dom
import { tabStorage } from "./support/tabStorage";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import ReviewCardOnStage from "./fixtures/ReviewCardOnStage.svelte";
import type { NavigationReviewItem } from "../src/lib/navigation/contracts";

const conversation = {
  conversation_id: "c", address_id: "t_1", owner_kind: "ticket" as const, owner_id: "t_1",
  title: "Reply in review", waiting_since: 1, recap: "",
};
const items: NavigationReviewItem[] = [
  { review_item_type: "ticket", ticket_id: "t_1", title: "Reply in review", waiting_since: 1, proposal: null, messages: [], ask: null },
  { review_item_type: "message", ...conversation, latest_sequence: 2, owner_read_through_sequence: 0 },
  { review_item_type: "ask", ...conversation, pending_ask: null, request_identity: "r" },
];

// Risk: the last card leaves inside an effect, as after a sent reply. The Stage's buttons then read
// the card before Review removes it, the page stops, and the reply box stays on screen.
it.each(items)("takes the last $review_item_type card and its buttons away", async (first) => {
  tabStorage(true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const page = mount(ReviewCardOnStage, { target: document.body, props: { first } });
  flushSync();
  expect(document.querySelectorAll("[data-stage-top-line] [data-skip]")).toHaveLength(1);
  page.finish();
  flushSync();
  expect(document.querySelector("[data-final]")).not.toBeNull();
  expect(document.querySelector("[data-skip]")).toBeNull();
  await unmount(page);
  document.body.replaceChildren();
});
