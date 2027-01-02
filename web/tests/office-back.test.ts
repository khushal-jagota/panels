// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import DesktopSetup from "../src/desktop/DesktopSetup.svelte";
import OfficeSteps from "./fixtures/OfficeSteps.svelte";

// Risk: the old step ends its motion after the new one stands there. When both use the same way
// back, the old step then removes Back, and a person who chose wrongly cannot leave.
it("keeps Back on the next step and clears the opening message on failure", async () => {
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
  async function finishTransitions() {
    for (let turn = 0; turn < 4; turn += 1) {
      for (const move of moves.splice(0)) move.onfinish?.();
      await vi.advanceTimersByTimeAsync(400);
    }
  }
  await finishTransitions();
  expect(names()).toEqual(["second"]);
  expect(back()).toBe(1);
  await unmount(component);

  // Installation finishes before the app knows whether it can open the home.
  let finish!: (view: { phase: string; problem: string }) => void;
  let report!: (view: { phase: string; step?: string; detail?: string }) => void;
  vi.stubGlobal("regularStaff", {
    storedServerAddress: () => null,
    thisMacSetup: () => ({ phase: "running", step: "install" }),
    homeSharingStart: () => null,
    serverSetup: () => ({ phase: "idle" }),
    thisMacQuestion: () => null,
    onThisMacSetup: (notify: typeof report) => { report = notify; },
    setUpThisMac: () => new Promise(resolve => { finish = resolve; }),
  });
  const setup = mount(DesktopSetup, { target: document.body });
  const opening = "Opening Regular Staff.";
  await vi.advanceTimersByTimeAsync(15_000);
  expect(document.body.textContent).toContain("Still at work.");
  expect(document.body.textContent).not.toContain(opening);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-step=progress] .line")].map(line => `${line.dataset.state} ${line.textContent?.trim()}`);
  expect(lines().slice(0, 4)).toEqual(["done Downloading", "done Checking the download", "runs Unpacking", "waits Making a place for your work"]);
  report({ phase: "running", step: "install", detail: "Connecting this computer." });
  flushSync();
  expect(lines().slice(-2)).toEqual(["done Starting Regular Staff", "runs Connecting this Mac"]);
  report({ phase: "done" });
  flushSync();
  expect(document.body.textContent).toContain(opening);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(document.body.textContent).toContain(opening);
  finish({ phase: "failed", problem: "Cannot connect." });
  await finishTransitions();
  expect(document.body.textContent).toContain("Setup stopped.");
  expect(document.body.textContent).not.toContain(opening);
  await unmount(setup);
});
