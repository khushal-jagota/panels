// @vitest-environment happy-dom
import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import { createArrival } from "../src/lib/pageMove/arrival";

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
});
