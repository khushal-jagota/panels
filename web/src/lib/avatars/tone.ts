import { appearance } from "../appearance.svelte";
import { wideLayout } from "../stage/frame.svelte";
import type { FeltTone } from "./oklab";

/** How far the Colour choice tones the characters down. The phone layout has no such choice and keeps the felt as it is drawn. */
export function characterTone(): FeltTone | undefined {
  if (!wideLayout.current) return undefined;
  return appearance.colour === "full" ? "soft" : "softer";
}
