// @vitest-environment happy-dom
import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import { createArrival, placeReview } from "../src/lib/pageMove/arrival";

it("restores only the last request and yields to the reader during a slow return", async () => {
  const page = document.createElement("main");
  page.innerHTML = '<div data-page-scroll data-page-body-waiting></div>';
  const scroll = page.firstElementChild!;
  const hidden = document.createElement("aside");
  hidden.innerHTML = '<div class="skeleton-region--fill" aria-busy="true"></div>';
  page.append(hidden);
  let height = 0;
  Object.defineProperty(scroll, "scrollHeight", { get: () => height });
  const uncover = vi.fn();
  const arrival = createArrival(page, uncover);
  arrival.start({ scroll: 200, conversation: null });
  arrival.start({ scroll: 75, conversation: null });
  await tick();
  expect(scroll.scrollTop).toBe(0);
  height = 100;
  scroll.removeAttribute("data-page-body-waiting");
  await vi.waitFor(() => expect(scroll.scrollTop).toBe(75));
  expect(uncover).toHaveBeenCalledTimes(1);

  scroll.setAttribute("data-page-body-waiting", "");
  arrival.start({ scroll: 200, conversation: null });
  await tick();
  window.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
  expect(arrival.pending).toBe(false);
  height = 300;
  scroll.removeAttribute("data-page-body-waiting");
  await tick();
  expect(scroll.scrollTop).toBe(75);
  expect(uncover).toHaveBeenCalledTimes(2);

  page.innerHTML = '<div data-deck-place><div data-deck-scroll><div data-review-loaded="false"></div></div></div>';
  const position = placeReview(page, 300);
  await tick();
  expect(position.read()).toBe(300);
  window.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
  expect(position.read()).toBe(0);
});

it("waits for the Manager and its lower content before clamping a return", async () => {
  const page = document.createElement("main");
  page.innerHTML = '<div class="skeleton-region--fill"><div class="skeleton-content"></div></div>';
  const content = page.firstElementChild!.firstElementChild!;
  const uncover = vi.fn();
  const arrival = createArrival(page, uncover);
  arrival.start({ scroll: 522, conversation: { state: "rest", place: null } });
  await tick();
  expect(arrival.pending).toBe(true);
  content.innerHTML = '<div data-page-scroll><div class="skeleton-region" aria-busy="true"></div></div>';
  const scroll = content.firstElementChild!;
  let height = 50;
  Object.defineProperty(scroll, "scrollHeight", { get: () => height });
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(uncover).not.toHaveBeenCalled();
  // The dock can shrink the page before it measures the last message.
  content.insertAdjacentHTML("beforeend", '<div class="conversation-layer"><div data-conversation-state="rest"></div></div>');
  height = 550;
  scroll.firstElementChild!.setAttribute("aria-busy", "false");
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(uncover).not.toHaveBeenCalled();
  expect(scroll.scrollTop).toBe(522);
  scroll.scrollTop = 506; // The browser clamps the first placement.
  height = 522;
  page.querySelector("[data-conversation-state]")!.setAttribute("data-rest-measured", "");
  await vi.waitFor(() => expect(scroll.scrollTop).toBe(522));
  expect(uncover).toHaveBeenCalledTimes(1);
});
