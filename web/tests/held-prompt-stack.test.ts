// @vitest-environment happy-dom
import { mount, tick, unmount, type ComponentProps } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QueuedMessageActions from "../src/components/conversation/composer/QueuedMessageActions.svelte";

const noop = () => undefined;
let shown: ReturnType<typeof mount> | null = null;

/** Draw the actions, press "…" when there is one, and give back the menu. */
async function openMenu(props: ComponentProps<typeof QueuedMessageActions>): Promise<HTMLElement | null> {
  if (shown) await unmount(shown);
  shown = mount(QueuedMessageActions, { target: document.body, props });
  const more = document.querySelector<HTMLButtonElement>("[data-conversation-held-more]");
  expect(document.querySelector("[role='menu']")).toBeNull();
  if (!more) return null;
  expect([more.getAttribute("aria-haspopup"), more.getAttribute("aria-expanded")]).toEqual(["menu", "false"]);
  more.click();
  await tick();
  expect(more.getAttribute("aria-expanded")).toBe("true");
  return document.querySelector<HTMLElement>("[data-conversation-held-menu]");
}

describe("actions on a queued message", () => {
  beforeEach(() => {
    // The test page has no top layer and no Web Animations.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.showPopover = noop;
    HTMLElement.prototype.hidePopover = noop;
    Element.prototype.animate = (() => ({ cancel: noop, finished: new Promise(noop) })) as unknown as Element["animate"];
  });
  afterEach(async () => {
    if (shown) await unmount(shown);
    shown = null;
    document.body.replaceChildren();
  });

  it("ties the menu and its actions to the single held prompt", async () => {
    const menu = (await openMenu({ heldPromptId: "hp-1", showSteer: true, running: true, onPromote: noop, onEdit: noop, onDiscard: noop }))!;

    expect(menu.querySelectorAll('[data-held-prompt-id="hp-1"]')).toHaveLength(2);
    expect(menu.querySelector('[data-conversation-held-edit="hp-1"]')).not.toBeNull();
    expect(menu.querySelector('[data-conversation-held-discard="hp-1"]')).not.toBeNull();
    expect([...menu.querySelectorAll("[role='menuitem']")].map((row) => row.textContent)).toEqual(["Send now", "Steer", "Edit", "Remove"]);
  });

  it("disables Steer for an idle turn and omits unavailable actions", async () => {
    const menu = (await openMenu({ heldPromptId: "hp-2", showSteer: true, onPromote: noop }))!;

    expect(menu.querySelector<HTMLButtonElement>('[data-conversation-held-promote="steer"]')!.disabled).toBe(true);
    expect(menu.querySelector("[data-conversation-held-edit], [data-conversation-held-discard]")).toBeNull();

    const unsupported = (await openMenu({ heldPromptId: "hp-2", running: true, onPromote: noop }))!;
    expect(unsupported.querySelector('[data-conversation-held-promote="steer"]')).toBeNull();
  });

  it("omits the menu when the message offers no actions", async () => {
    expect(await openMenu({ heldPromptId: "hp-3", showSteer: true })).toBeNull();
  });
});
