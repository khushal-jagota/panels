/* Khushal chose that a change of color crossfades, and that a Review card that lands pulses in
 * its color. */
export type ColourStep = "deep" | "rest" | "lit" | "fill" | "light";

export function colourStep(colour: string, step: ColourStep): string {
  return `var(--light-theme-${colour}-${step}, var(--${colour}-${step}))`;
}

export const SEAM_PULSE_STEP: ColourStep = "rest";

/** The pulse starts this long after its card starts to arrive. */
export const PULSE_DELAY_MS = 60;

export type PulseTiming = { in: number; hold: number; out: number; total: number };

function milliseconds(value: string): number {
  const number = parseFloat(value);
  if (!Number.isFinite(number)) return 0;
  return value.trim().endsWith("ms") ? number : number * 1000;
}

const tokenCache = new WeakMap<Element, Map<string, number>>();

export function tokenMilliseconds(name: string, element: Element = document.documentElement): number {
  let byName = tokenCache.get(element);
  const cached = byName?.get(name);
  if (cached !== undefined) return cached;
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  const value = milliseconds(raw);
  if (raw) {
    if (!byName) { byName = new Map(); tokenCache.set(element, byName); }
    byName.set(name, value);
  }
  return value;
}

export function pulseTiming(element: Element = document.documentElement): PulseTiming {
  const timing = {
    in: tokenMilliseconds("--pulse-in", element),
    hold: tokenMilliseconds("--pulse-hold", element),
    out: tokenMilliseconds("--pulse-out", element),
  };
  return { ...timing, total: timing.in + timing.hold + timing.out };
}

export const PULSE_OUT_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";

export function pulseKeyframes(timing: PulseTiming): Keyframe[] {
  const peak = 1;
  return [
    { opacity: 0, easing: "ease-out" },
    { opacity: peak, offset: timing.in / timing.total, easing: "linear" },
    { opacity: peak, offset: (timing.in + timing.hold) / timing.total, easing: PULSE_OUT_EASING },
    { opacity: 0 },
  ];
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export type ReviewSeamView =
  | { card: string; colour: string | null }
  | { final: "new" | "quiet" }
  | null;

export type SeamTarget = { colour: string | null; step: ColourStep };

export function seamTarget(place: string | null, review: ReviewSeamView): SeamTarget | null {
  if (!review) return { colour: place, step: "deep" };
  if ("final" in review) return { colour: place, step: review.final === "new" ? "lit" : "deep" };
  return review.colour ? { colour: review.colour, step: "deep" } : null;
}

export function reviewCardLanded(previous: ReviewSeamView, next: ReviewSeamView): string | null {
  if (!previous || !next || !("card" in previous) || !("card" in next)) return null;
  return next.card !== previous.card ? next.colour : null;
}

function sameView(a: ReviewSeamView, b: ReviewSeamView): boolean {
  if (!a || !b) return a === b;
  if ("final" in a) return "final" in b && a.final === b.final;
  return "card" in b && a.card === b.card && a.colour === b.colour;
}

let reviewView: ReviewSeamView = null;
const listeners = new Set<(view: ReviewSeamView) => void>();

export const reviewSeams = {
  show(view: ReviewSeamView): void {
    if (sameView(view, reviewView)) return;
    reviewView = view;
    for (const listener of listeners) listener(view);
  },
  current(): ReviewSeamView {
    return reviewView;
  },
  subscribe(listener: (view: ReviewSeamView) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
