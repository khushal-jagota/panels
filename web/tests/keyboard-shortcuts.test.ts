import { describe, expect, it } from "vitest";
import { ariaKeyShortcuts, isChord, keyCap, shortcutFor } from "../src/lib/keyboard/shortcuts";
import { registerShortcut, shortcutAction } from "../src/lib/keyboard/layer.svelte";

const press = (key: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

// Risk: A wrong modifier gives Windows the Mac's keys or none, and a plain key matching a chord
// fires while typing.
describe("the shortcut table", () => {
  it("reads ⌘ on a Mac and Ctrl elsewhere, and nothing with the other one", () => {
    expect(shortcutFor(press("k", { metaKey: true }), true)).toBe("commands");
    expect(shortcutFor(press("k", { ctrlKey: true }), false)).toBe("commands");
    expect(shortcutFor(press("k", { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(press("k", { metaKey: true }), false)).toBeNull();
    expect(shortcutFor(press("I", { metaKey: true }), true)).toBe("review");
    expect(shortcutFor(press(",", { ctrlKey: true }), false)).toBe("settings");
    expect(shortcutFor(press("k", { metaKey: true, altKey: true }), true)).toBeNull();
  });

  it("tells Approve from Send back, and B, O and U from the plain letters", () => {
    expect(shortcutFor(press("Enter", { metaKey: true }), true)).toBe("approve");
    expect(shortcutFor(press("Enter", { metaKey: true, shiftKey: true }), true)).toBe("sendBack");
    expect(shortcutFor(press("Enter", { ctrlKey: true, shiftKey: true }), false)).toBe("sendBack");
    expect(shortcutFor(press("b", { metaKey: true }), true)).toBe("sidebar");
    expect(shortcutFor(press("o", { ctrlKey: true }), false)).toBe("openTicket");
    expect(shortcutFor(press("B", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });

  // A letter starts a note, so no letter may have a use of its own.
  it("gives the arrows and Enter to the page, and every letter to its box", () => {
    expect(["Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((key) => shortcutFor(press(key), true)))
      .toEqual(["go", "previous", "skip", "up", "down"]);
    for (const key of "abcdefghijklmnopqrstuvwxyz/") expect(shortcutFor(press(key), true)).toBeNull();
    expect(shortcutFor(press("ArrowDown", { shiftKey: true }), true)).toBeNull();
    expect(shortcutFor(press("?", { shiftKey: true }), true)).toBe("sheet");
    expect(shortcutFor(press("/", { metaKey: true }), true)).toBe("sheet");
    expect(shortcutFor(press("/", { ctrlKey: true, shiftKey: true }), false)).toBe("sheet");
  });

  it("lets only chords through while typing", () => {
    expect(isChord(press("Enter", { metaKey: true }), true)).toBe(true);
    expect(isChord(press("/", { ctrlKey: true }), false)).toBe(true);
    expect(isChord(press("?", { shiftKey: true }), true)).toBe(false);
    expect(isChord(press("ArrowRight"), true)).toBe(false);
    expect(isChord(press("Enter"), true)).toBe(false);
  });

  it("names keys for the platform", () => {
    expect(keyCap("⇧⌘↩", true)).toBe("⇧⌘↩");
    expect(keyCap("⇧⌘↩", false)).toBe("Ctrl+Shift+Enter");
    expect(keyCap("⌘B", false)).toBe("Ctrl+B");
    expect(ariaKeyShortcuts("sidebar", true)).toBe("Meta+B");
    expect(ariaKeyShortcuts("approve", false)).toBe("Control+Enter");
  });
});

// A key registration that outlives its page keeps firing elsewhere; this happened when the list
// held proxies of the owners' objects.
describe("the keys a page registers", () => {
  it("answer only while registered and available, the newest first", () => {
    const older = { id: "skip" as const, run: () => undefined };
    const newer = { id: "skip" as const, run: () => undefined, available: (from: Element | null) => from === null };
    const stopOlder = registerShortcut(older);
    const stopNewer = registerShortcut(newer);
    expect(shortcutAction("skip")).toBe(newer);
    expect(shortcutAction("skip", {} as Element)).toBe(older);
    stopNewer();
    expect(shortcutAction("skip")).toBe(older);
    stopOlder();
    expect(shortcutAction("skip")).toBeUndefined();
  });
});
