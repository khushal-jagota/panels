/** The part of the page that scrolls, wherever the focus is. */
function surface(): HTMLElement | null {
  let best: HTMLElement | null = null, size = 0;
  for (const element of document.querySelectorAll<HTMLElement>("[data-page-frame] *")) {
    if (element.scrollHeight <= element.clientHeight + 1 || element.closest("[inert], [data-deck-leaving], textarea")) continue;
    const area = element.clientHeight * element.clientWidth;
    if (area <= size || !/auto|scroll/.test(getComputedStyle(element).overflowY)) continue;
    best = element; size = area;
  }
  return best;
}
const LINE = 80;
export function scrollPage(key: string): boolean {
  const page = surface();
  if (!page) return false;
  const screen = page.clientHeight * 0.85;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const by = { PageDown: screen, PageUp: -screen, ArrowDown: LINE, ArrowUp: -LINE, Home: -page.scrollHeight, End: page.scrollHeight }[key];
  if (by === undefined) return false;
  page.scrollBy({ top: by, behavior: calm || key.startsWith("Arrow") ? "auto" : "smooth" });
  return true;
}
