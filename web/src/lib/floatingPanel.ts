import { autoUpdate, computePosition, flip, hide, offset, shift, size, type Placement, type VirtualElement } from "@floating-ui/dom";
import type { Attachment } from "svelte/attachments";
import { desktopPopovers, openPopover, type PopoverSide } from "./motion/popover";

export type { Placement as FloatingPanelPlacement };

const TRIGGER_GAP = 6;
const PHONE_TRIGGER_GAP = 4;
const VIEWPORT_MARGIN = 8;

/** One row at a time is raised (app.css, "Popovers"). After a key it is the row that the keyboard is
 *  on, marked here with `data-keys`, and after a real move of the pointer the row under it. */
function followKeyboard(panel: HTMLElement): () => void {
  const keys = () => { panel.dataset.keys = ""; };
  const pointer = (event: PointerEvent) => { if (event.movementX || event.movementY) delete panel.dataset.keys; };
  if (document.activeElement?.matches(":focus-visible")) keys();
  panel.addEventListener("keydown", keys, true);
  panel.addEventListener("pointermove", pointer);
  return () => { panel.removeEventListener("keydown", keys, true); panel.removeEventListener("pointermove", pointer); };
}

/** Float a menu or picker panel beside its trigger, the standard way.
 *
 * The panel carries `popover="manual"`, so it draws in the browser's top layer, in front
 * of everything on the page, the conversation dock included. Floating UI places it against
 * the window: on the preferred side when it fits, on the other side when it does not,
 * slid along the edge to stay on screen, and no taller than the room on its side. It stays
 * attached to the trigger while the page scrolls, and is hidden while the trigger is
 * scrolled out of view. On desktop it also opens the panel (lib/motion/popover.ts), because the
 * side that it stands on is known here. The panel's look is `popover-panel` in app.css.
 *
 * Use it as `{@attach floatingPanel(trigger, "bottom-start")}` on an element that is only
 * mounted while the menu is open. The trigger can be a point, such as where a right-click
 * landed. `afterFirstPlacement` runs once, when the panel first has
 * its place and height, for work that needs them, such as scrolling the chosen row into view. */
export function floatingPanel(
  trigger: Element | VirtualElement | null | undefined,
  placement: Placement = "bottom-start",
  afterFirstPlacement?: () => void,
  /** The height that the panel can grow to while it is open. It then opens on the side that has the
   *  most room, and stays there. */
  growsTo?: number
): Attachment<HTMLElement> {
  return (panel) => {
    if (!trigger) return;
    panel.showPopover();
    const desktop = desktopPopovers();
    const stopKeyboard = followKeyboard(panel);
    let placed = false;
    if (growsTo !== undefined) {
      const { top, bottom } = trigger.getBoundingClientRect();
      const below = window.innerHeight - bottom;
      if (below < growsTo && top > below) placement = placement.replace("bottom", "top") as Placement;
    }
    async function place(): Promise<void> {
      if (!trigger) return;
      // Measure the panel uncapped so an earlier cap does not decide the side; uncapped, inner
      // lists lose their scroll position, so restore it.
      const scrolled = [panel, ...panel.querySelectorAll<HTMLElement>("*")]
        .filter((element) => element.scrollTop > 0)
        .map((element) => [element, element.scrollTop] as const);
      panel.style.maxHeight = "";
      const { x, y, placement: placedAt, middlewareData } = await computePosition(trigger, panel, {
        strategy: "fixed",
        placement,
        middleware: [
          offset(desktop ? TRIGGER_GAP : PHONE_TRIGGER_GAP),
          growsTo === undefined && flip({ padding: VIEWPORT_MARGIN }),
          shift({ padding: VIEWPORT_MARGIN }),
          size({
            padding: VIEWPORT_MARGIN,
            apply({ availableHeight, elements }) {
              const room = `${Math.max(0, availableHeight)}px`;
              elements.floating.style.maxHeight = room;
              elements.floating.style.setProperty("--panel-room", room);
            }
          }),
          hide()
        ]
      });
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
      panel.style.visibility = middlewareData.hide?.referenceHidden ? "hidden" : "";
      for (const [element, top] of scrolled) element.scrollTop = top;
      if (!placed) {
        placed = true;
        if (desktop) openPopover(panel, placedAt.split("-")[0] as PopoverSide);
        afterFirstPlacement?.();
      }
    }
    const stop = autoUpdate(trigger, panel, () => void place());
    return () => {
      stop();
      stopKeyboard();
      if (panel.matches(":popover-open")) panel.hidePopover();
    };
  };
}
