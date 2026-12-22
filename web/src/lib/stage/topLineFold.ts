export type TopLineMeasure = {
  rowWidth: number;
  contextWidth: number;
  contextMinWidth: number;
  actionWidths: readonly number[];
  rowGap: number;
  moreWidth: number;
};

export function foldedActionCount(measure: TopLineMeasure): number {
  const context = Math.min(measure.contextWidth, measure.contextMinWidth);
  const fits = (shown: number): boolean => {
    const folded = shown < measure.actionWidths.length;
    const parts = [...measure.actionWidths.slice(0, shown), ...(folded ? [measure.moreWidth] : [])];
    const actions = parts.reduce((sum, width) => sum + width, 0);
    const gap = context > 0 && parts.length > 0 ? measure.rowGap : 0;
    return context + gap + actions <= measure.rowWidth;
  };
  for (let shown = measure.actionWidths.length; shown > 0; shown--) {
    if (fits(shown)) return measure.actionWidths.length - shown;
  }
  return measure.actionWidths.length;
}
