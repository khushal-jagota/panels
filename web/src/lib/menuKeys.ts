/** Up, Down, Home and End move the focus through the rows of a menu. Returns whether the key was one of them. */
export function moveMenuFocus(event: KeyboardEvent, rows: readonly HTMLElement[]): boolean {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || rows.length === 0) return false;
  event.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
    : event.key === "ArrowDown" ? (at + 1) % rows.length : at > 0 ? at - 1 : rows.length - 1;
  rows[next].focus({ preventScroll: true });
  rows[next].scrollIntoView({ block: "nearest" });
  return true;
}
