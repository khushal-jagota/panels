/**
 * CSS timing tokens in assets/tokens.css are written from this file by `node
 * web/scripts/write-timing-tokens.ts`; a test checks the copy is current.
 */
export const TIMINGS = {
  state: { duration: 0.15 },
  move: { duration: 0.25 },
  colour: { duration: 0.35 },
} as const;

export type TimingName = keyof typeof TIMINGS;

export const EASE = "cubic-bezier(0, 0, 0.58, 1)";
const [X1, Y1, X2, Y2] = [0, 0, 0.58, 1];

export const MAKE_ROOM_MS = Math.round(TIMINGS.move.duration * 450);
export const FOCUS_EXIT_MS = 110;
/** For an element that is hidden already. At 0, Svelte keeps the others that go in the same step. */
export const HIDDEN_EXIT_MS = 1;
/** A desktop popover or tooltip goes this fast (`--motion-fast`), so it is gone before the next thing. */
export const POPOVER_EXIT_MS = 90;
/** The lamps on the last picture of the memory setup come on this slowly. */
export const LAMPS_MS = 700;

export function ease(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const bezier = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (low + high) / 2;
    if (bezier(X1, X2, mid) < t) low = mid;
    else high = mid;
  }
  return bezier(Y1, Y2, (low + high) / 2);
}

export function cssTiming(name: TimingName): { easing: string; milliseconds: number } {
  return { easing: EASE, milliseconds: Math.round(TIMINGS[name].duration * 1000) };
}

export function timingProgress(name: TimingName): { duration: number; easing: (t: number) => number } {
  return { duration: Math.round(TIMINGS[name].duration * 1000), easing: ease };
}

export function timingTokens(): string {
  const lines = Object.keys(TIMINGS).map((name) => `  --timing-${name}-duration: ${cssTiming(name as TimingName).milliseconds}ms;`);
  lines.push(`  --timing-make-room: ${MAKE_ROOM_MS}ms;`);
  lines.push(`  --motion-focus-exit: ${FOCUS_EXIT_MS}ms;`);
  lines.push(`  --motion-lamps: ${LAMPS_MS}ms;`);
  lines.push(`  --timing-ease: ${EASE};`);
  return lines.join("\n");
}
