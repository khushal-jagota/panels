// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import OfficeSteps from "./fixtures/OfficeSteps.svelte";

// Risk: the old step ends its motion after the new one stands there. When both use the same way
// back, the old step then removes Back, and a person who chose wrongly cannot leave.
it("keeps Back for the new step after the old one has left", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  const moves: { onfinish: (() => void) | null }[] = [];
  Element.prototype.animate = (() => {
    const move = { onfinish: null, cancel() {}, currentTime: 0, startTime: 0, playState: "running" };
    moves.push(move);
    return move;
  }) as unknown as typeof Element.prototype.animate;
  HTMLImageElement.prototype.decode = async () => {};
  const component = mount(OfficeSteps, { target: document.body });
  const names = () => [...document.querySelectorAll<HTMLElement>("[data-step]")].map((step) => step.dataset.step);
  const back = () => [...document.querySelectorAll("button")].filter((button) => button.textContent === "Back").length;
  flushSync();
  await vi.advanceTimersByTimeAsync(10);
  expect(back()).toBe(1);

  component.next();
  flushSync();
  await vi.advanceTimersByTimeAsync(10);
  expect(names()).toEqual(["first", "second"]);
  for (let turn = 0; turn < 4; turn += 1) {
    for (const move of moves.splice(0)) move.onfinish?.();
    await vi.advanceTimersByTimeAsync(400);
  }
  expect(names()).toEqual(["second"]);
  expect(back()).toBe(1);
  void unmount(component);
});
