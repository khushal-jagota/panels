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

let fromCard = false;
/** Send a key that a person pressed in the HTML of a card or in an open file. People press ⌘↩ there to send their answers, and the HTML can ask for the key itself. */
export function sendCardKey(send: () => void): void {
  fromCard = true;
  try { send(); } finally { fromCard = false; }
}

/** ⌘↩ and ⇧⌘↩ on a decision. From the HTML of a card or from an open file, they only show it. With a note, ⌘↩ shows Approve first and does it on the second press, because many people send a note with ⌘↩. False if it only showed. */
export function pressDecision(button: HTMLButtonElement): boolean {
  const note = button.matches("[data-accept]") ? button.closest("[data-proposal-id], [data-review-card]")?.querySelector("textarea")?.value.trim() : "";
  const shown = button === document.activeElement;
  // The button shows which one the keys pressed.
  if (fromCard || !button.matches("[data-review-send]")) button.focus({ preventScroll: true });
  if (fromCard || (note && !shown)) return false;
  button.click();
  return true;
}
