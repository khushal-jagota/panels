// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, test } from "vitest";
import StageTopCard from "../src/components/stage/StageTopCard.svelte";
import { stageSidebar } from "../src/lib/stage/frame.svelte";

// Risk: the press and the click after it both change the sidebar, so it comes straight back.
test("the sidebar changes once, when the finger goes down, and also for a click of the keyboard", () => {
  const card = mount(StageTopCard, { target: document.body, props: { reviewCount: 0 } });
  const button = document.querySelector<HTMLButtonElement>("[data-stage-sidebar-button]")!;
  const press = (init: PointerEventInit = {}) => { button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, ...init })); flushSync(); };
  const click = (detail: number) => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); flushSync(); };
  press();
  expect(stageSidebar.hidden).toBe(true);
  click(1);
  expect(stageSidebar.hidden).toBe(true);
  click(0);
  expect(stageSidebar.hidden).toBe(false);
  press({ button: 2 });
  expect(stageSidebar.hidden).toBe(false);
  press();
  // The finger left the button, so no click came. The keyboard still works.
  click(0);
  expect(stageSidebar.hidden).toBe(false);
  void unmount(card);
});
