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

/** ⌘↩ and ⇧⌘↩ on a decision. With a note, ⌘↩ shows Approve first and does it on the second press, because many people send a note with ⌘↩. False if it only showed. */
export function pressDecision(button: HTMLButtonElement): boolean {
  const note = button.matches("[data-accept]") ? button.closest("[data-proposal-id], [data-review-card]")?.querySelector("textarea")?.value.trim() : "";
  const shown = button === document.activeElement;
  // The button shows which one the keys pressed.
  if (!button.matches("[data-review-send]")) button.focus({ preventScroll: true });
  if (note && !shown) return false;
  button.click();
  return true;
}
