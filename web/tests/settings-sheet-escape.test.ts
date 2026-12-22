// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import SettingsSheet from "../src/components/settings/SettingsSheet.svelte";

// Risk: Chromium closes a dialog after a few Escapes, also when its `cancel` event is refused.
// "Add a machine" then loses a credential that Regular Staff shows once. Only a key that is
// stopped before the browser acts on it keeps the sheet, wherever the focus is.
it("stops every Escape while the sheet is open, and leaves the key alone after that", async () => {
  const onCancel = vi.fn();
  const sheet = mount(SettingsSheet, { target: document.body, props: {
    title: "Add a machine", onCancel, children: createRawSnippet(() => ({ render: () => "<input />" }))
  } });
  flushSync();
  const escape = (target: EventTarget) => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(escape(document.body)).toBe(false);

  sheet.open();
  // A press that disables the focused control leaves the focus on the page.
  const targets = [document.querySelector("dialog input")!, document.querySelector("dialog")!, document.body, document.body];
  expect(targets.map(escape)).toEqual([true, true, true, true]);
  expect(onCancel).toHaveBeenCalledTimes(4);
  expect(sheet.isOpen()).toBe(true);
  await unmount(sheet);
});
