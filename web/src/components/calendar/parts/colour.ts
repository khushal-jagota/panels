/** The steps of one color of the app, such as `colour-6`, in the theme that is on. A color that the person mixed gets
 *  the same steps. */
const own = (colour: string): boolean => colour.startsWith("#");
export const fillOf = (colour: string): string => own(colour) ? colour : `var(--${colour}-fill)`;
const MIXED: Record<string, (colour: string) => string> = {
  deep: (c) => `color-mix(in oklab, ${c} 30%, var(--mix-ground))`, rest: (c) => `color-mix(in oklab, ${c} 50%, var(--mix-ground))`, lit: (c) => `color-mix(in oklab, ${c} 84%, black)`,
  fill: (c) => c, light: (c) => `color-mix(in oklab, ${c} 50%, var(--mix-ink))`,
};
export const steps = (colour: string): string => ["deep", "rest", "lit", "fill", "light"]
  .map((step) => `--${step}:${own(colour) ? MIXED[step]!(colour) : `var(--light-theme-${colour}-${step}, var(--${colour}-${step}))`}`).join(";");
