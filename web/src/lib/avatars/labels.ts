/** In the order of `colourIndex` (felt.ts). */
export const AVATAR_COLOUR_NAMES = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose", "Azure", "Chocolate", "Purple", "Gold", "Steel", "Bubblegum", "Lime", "Lavender"];
/** Swatches bright enough to need a dark check mark. */
export const BRIGHT_COLOURS: readonly string[] = ["colour-14", "colour-15", "colour-16"];
export function avatarLabel(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}
