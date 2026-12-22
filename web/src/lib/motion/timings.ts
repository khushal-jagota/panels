/** Panels' timings: the one place a move's pace and curve are written.
 *
 * Every move takes a fixed time on one plain curve, CSS's `ease-out`: it starts at speed and
 * slows to a stop on its target. Nothing overshoots and nothing creeps in at the end. A move
 * that changes its target halfway starts again from where the thing is, on the same curve.
 *
 * CSS gets the timings as tokens (`--timing-*` in assets/tokens.css), written from this file by
 * `node web/scripts/write-timing-tokens.ts`. A test checks that the copy is current. */
export const TIMINGS = {
  /** A small change in place: a pill, an icon, a count, a menu, a row fading out. */
  state: { duration: 0.15 },
  /** Anything that moves or changes size: the sidebar and its cards, rows, the composer,
   *  sheets, Review's cards. */
  move: { duration: 0.25 },
  /** Colour across a large area: the gutter. Slow enough to read as a fade, never a cut. */
  colour: { duration: 0.35 },
} as const;

export type TimingName = keyof typeof TIMINGS;

/** The one curve, as CSS writes it and as its two control points. */
export const EASE = "cubic-bezier(0, 0, 0.58, 1)";
const [X1, Y1, X2, Y2] = [0, 0, 0.58, 1];

/** How long a thing that arrives in new space waits for that space to open, so it never lands on
 *  top of what is still moving out of its way: nearly half the move. */
export const MAKE_ROOM_MS = Math.round(TIMINGS.move.duration * 450);
/** Focus fades the departing bubble in place as its neighbors move together. */
export const FOCUS_EXIT_MS = 110;
/** A desktop popover or tooltip goes this fast (`--motion-fast`), so it is gone before the next thing. */
export const POPOVER_EXIT_MS = 90;

/** The curve's progress (0..1) at a fraction `t` (0..1) of the move's time. */
export function ease(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const bezier = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  // x(s) only grows, so halving finds the s whose x is t.
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (low + high) / 2;
    if (bezier(X1, X2, mid) < t) low = mid;
    else high = mid;
  }
  return bezier(Y1, Y2, (low + high) / 2);
}

/** A timing as milliseconds and the CSS curve, for Web Animations and CSS. */
export function cssTiming(name: TimingName): { easing: string; milliseconds: number } {
  return { easing: EASE, milliseconds: Math.round(TIMINGS[name].duration * 1000) };
}

/** A timing as milliseconds and a progress function, for a Svelte transition. */
export function timingProgress(name: TimingName): { duration: number; easing: (t: number) => number } {
  return { duration: Math.round(TIMINGS[name].duration * 1000), easing: ease };
}

/** The tokens block in assets/tokens.css: a duration for each timing and the one curve. */
export function timingTokens(): string {
  const lines = Object.keys(TIMINGS).map((name) => `  --timing-${name}-duration: ${cssTiming(name as TimingName).milliseconds}ms;`);
  lines.push(`  --timing-make-room: ${MAKE_ROOM_MS}ms;`);
  lines.push(`  --motion-focus-exit: ${FOCUS_EXIT_MS}ms;`);
  lines.push(`  --timing-ease: ${EASE};`);
  return lines.join("\n");
}
