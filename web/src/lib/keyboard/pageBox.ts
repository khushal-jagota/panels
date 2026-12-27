const PAGE_BOXES = "[data-review-revision-input], [data-review-reply], [data-conversation-input]";

export function pageBox(root: ParentNode = document): HTMLElement | null {
  for (const box of root.querySelectorAll<HTMLElement>(PAGE_BOXES)) {
    if (box.closest("[inert], [data-deck-leaving]") || box.getClientRects().length === 0 || getComputedStyle(box).visibility === "hidden") continue;
    if (box instanceof HTMLTextAreaElement && box.disabled) continue;
    return box;
  }
  return null;
}

export function isPageBox(element: Element | null): boolean {
  return element?.matches(PAGE_BOXES) ?? false;
}
