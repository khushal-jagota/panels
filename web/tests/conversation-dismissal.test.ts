import { afterEach, expect, it, vi } from "vitest";
import { createConversationDismissal, isPrimaryPressOutsideConversation } from "../src/lib/conversation/dismissal";

afterEach(() => vi.unstubAllGlobals());

it("dismisses for a primary press in a visible registered artifact and removes listeners, and keeps a phone message box open", () => {
  const windowEvents = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  vi.stubGlobal("window", windowEvents);
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("getComputedStyle", () => ({ overflowX: "visible", overflowY: "visible" }));
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const dismiss = vi.fn();
  const controller = createConversationDismissal(dismiss);
  let contents = new EventTarget();
  const inside = new EventTarget();
  const frame = Object.assign(new EventTarget(), {
    contentDocument: contents, contentWindow: inside, isConnected: true, closest: () => null,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 10, right: 400, top: 10, bottom: 400 }),
    parentElement: null
  });
  const host = Object.assign(new EventTarget(), { contains: (node: unknown) => node === frame });
  const surface = controller.surface(host as unknown as HTMLElement);
  const unregister = controller.registerArtifactFrame(frame as unknown as HTMLIFrameElement);
  const press = (primary: boolean, button: number) => {
    const event = new Event("pointerdown");
    Object.defineProperties(event, { isPrimary: { value: primary }, button: { value: button } });
    contents.dispatchEvent(event);
  };
  press(false, 0); press(true, 1);
  expect(dismiss).not.toHaveBeenCalled();
  press(true, 0);
  expect(dismiss).toHaveBeenCalledTimes(1);
  // The frame moves on. The next page hears presses as it starts, long before its load.
  inside.dispatchEvent(new Event("pagehide"));
  frames.shift()!();
  frame.contentDocument = contents = new EventTarget();
  frames.shift()!();
  press(true, 0);
  expect(dismiss).toHaveBeenCalledTimes(2);
  unregister(); press(true, 0);
  expect(dismiss).toHaveBeenCalledTimes(2);
  surface.destroy();

  // On a phone, a press beside the pane keeps the message box open. The edge is 720 pixels (#656).
  vi.stubGlobal("Element", class {});
  const pressBesideThePane = (width: number): boolean => {
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: width <= Number(/^\(max-width: (\d+)px\)$/.exec(query)![1]) }) });
    // The press lands on the layer around the pane, never on the pane itself.
    const target = Object.assign(new Element(), { closest: (selector: string) => selector.includes(".conversation-layer") ? {} : null });
    return isPrimaryPressOutsideConversation({ isPrimary: true, button: 0, target } as unknown as PointerEvent);
  };
  expect(pressBesideThePane(720)).toBe(false);
  expect(pressBesideThePane(721)).toBe(true);
});
