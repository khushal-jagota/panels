/**
 * CSS text-overflow cuts at the last glyph that fits, so a cut just after a word leaves a space
 * before the ellipsis.
 */
export const TITLE_ELLIPSIS = "…";

export function fitTitle(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text;
  const characters = Array.from(text);
  const shown = (count: number): string => `${characters.slice(0, count).join("").trimEnd()}${TITLE_ELLIPSIS}`;
  let low = 0;
  let high = characters.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(shown(middle))) low = middle;
    else high = middle - 1;
  }
  return low === 0 ? TITLE_ELLIPSIS : shown(low);
}

export function fittedTitle(node: HTMLElement, title: string, frame = ".chat-head"): { update(next: string): void; destroy(): void } {
  let current = title;
  const fits = (candidate: string): boolean => {
    node.textContent = candidate;
    return node.scrollWidth <= node.clientWidth;
  };
  const refit = (): void => { node.textContent = fitTitle(current, fits); };
  const watched = node.closest<HTMLElement>(frame) ?? node.parentElement;
  let watchedWidth = -1;
  const observer = typeof ResizeObserver === "undefined" || !watched
    ? null
    : new ResizeObserver(() => {
        if (watched.clientWidth === watchedWidth) return;
        watchedWidth = watched.clientWidth;
        refit();
      });
  if (watched) observer?.observe(watched);
  refit();
  document.fonts?.addEventListener("loadingdone", refit);
  return {
    update(next: string): void { current = next; refit(); },
    destroy(): void { observer?.disconnect(); document.fonts?.removeEventListener("loadingdone", refit); },
  };
}
