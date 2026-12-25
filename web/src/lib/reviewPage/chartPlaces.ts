/** The place of a chart in the final page of Review, in the pixels of its frame. */
export type ChartPlace = {
  id: string;
  /** Only the figure of the chart, in the look of the words around it. */
  figure: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
  /** The look of the words around a figure, as CSS. */
  look: string;
};
const LOOK = ["color", "font-family", "font-size", "font-style", "font-weight", "letter-spacing"];
function lookOf(said: unknown): string {
  const style = document.createElement("span").style;
  for (const [at, name] of LOOK.entries()) style.setProperty(name, String(Array.isArray(said) ? said[at] : ""));
  return style.cssText;
}
export type ChartSize = { width: number; height: number };

/** The HTML can send anything, so only saved charts count, each one time, and no wider than the page. */
export function chartPlaces(said: unknown, saved: readonly string[], pageWidth: number): ChartPlace[] {
  if (!Array.isArray(said)) return [];
  const places = new Map<string, ChartPlace>();
  for (const one of said) {
    if (typeof one !== "object" || one === null) continue;
    const { id, figure, left, top, width, height, look } = one;
    if (!saved.includes(id) || places.has(id) || ![left, top, width, height].every(Number.isFinite)) continue;
    places.set(id, { id, figure: figure === true, left, top, width: Math.min(width, pageWidth), height, look: lookOf(look) });
  }
  return [...places.values()];
}

/** True when the HTML keeps a place as large as each chart, so nothing moves after it shows. */
export const placesKept = (places: readonly ChartPlace[], sizes: Readonly<Record<string, ChartSize>>): boolean =>
  places.every(({ id, figure, width, height }) => {
    const size = sizes[id];
    return !!size && (figure ? Math.abs(width - size.width) < 1 : height > size.height - 1);
  });
