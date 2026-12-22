/** In the order of `colourIndex` (felt.ts). */
export const AVATAR_COLOUR_NAMES = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose", "Azure", "Chocolate", "Purple", "Gold", "Steel"];
export function avatarLabel(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}
