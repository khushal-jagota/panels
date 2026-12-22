import { autoUpdate, computePosition, flip, hide, offset, shift, size, type Placement, type VirtualElement } from "@floating-ui/dom";
import type { Attachment } from "svelte/attachments";

export type { Placement as FloatingPanelPlacement };

const TRIGGER_GAP = 4;
const VIEWPORT_MARGIN = 8;

export function floatingPanel(
  trigger: Element | VirtualElement | null | undefined,
  placement: Placement = "bottom-start",
  afterFirstPlacement?: () => void
): Attachment<HTMLElement> {
  return (panel) => {
    if (!trigger) return;
    panel.showPopover();
    let placed = false;
    async function place(): Promise<void> {
      if (!trigger) return;
      // Measure the panel uncapped so an earlier cap does not decide the side; uncapped, inner
      // lists lose their scroll position, so restore it.
      const scrolled = [panel, ...panel.querySelectorAll<HTMLElement>("*")]
        .filter((element) => element.scrollTop > 0)
        .map((element) => [element, element.scrollTop] as const);
      panel.style.maxHeight = "";
      const { x, y, middlewareData } = await computePosition(trigger, panel, {
        strategy: "fixed",
        placement,
        middleware: [
          offset(TRIGGER_GAP),
          flip({ padding: VIEWPORT_MARGIN }),
          shift({ padding: VIEWPORT_MARGIN }),
          size({
            padding: VIEWPORT_MARGIN,
            apply({ availableHeight, elements }) {
              elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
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
        afterFirstPlacement?.();
      }
    }
    const stop = autoUpdate(trigger, panel, () => void place());
    return () => {
      stop();
      if (panel.matches(":popover-open")) panel.hidePopover();
    };
  };
}
