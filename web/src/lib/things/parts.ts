import type { ThingKind, ThingParts, ThingScreen } from "./contracts";

let handedIn: ThingParts | null = null;

/** Once, before the first page. */
export function handInThings(parts: ThingParts): void { handedIn = parts; }

export function thingParts(): ThingParts {
  if (!handedIn) throw new Error("The window started without its kinds of things.");
  return handedIn;
}

/** Null if this kind does not open here. */
export function screenOf(kind: ThingKind): ThingScreen | null {
  const screen = thingParts().screens[kind];
  return "no" in screen ? null : screen;
}
