import { next_default_avatar, next_manager_colour } from "../../../../server/managers/logic/avatar";
import type { Look } from "../avatars/avatars.svelte";

export const STICKERS_IN_ORDER = 10;
/** The shop takes no more designs than this in one order of ten. */
export const MOST_DESIGNS = 5;
export const SHOP_LINK = "https://decalempire.co.uk/products/10-custom-stickers?size=100mm&material=matte-vinyl&qty=10";

export type Sticker = { id: string; look: Look };
/** Stays while the app is open. Null until the page first knows the staff. */
export const stickerSheet = $state<{ stickers: Sticker[] | null }>({ stickers: null });
let made = 0;
const sticker = (look: Look): Sticker => ({ id: `sticker-${made++}`, look: { ...look } });

const sameLook = (a: Look, b: Look) => a.avatar.character === b.avatar.character && a.avatar.eyes === b.avatar.eyes
  && a.colour === b.colour && !!a.black_and_white === !!b.black_and_white;
export const whoLooksLike = <Person extends { look: Look }>(staff: readonly Person[], look: Look) => staff.find((person) => sameLook(person.look, look));

/** Someone of the staff who has no sticker yet, or else a new character. */
function nextLook(staff: readonly Look[], shown: readonly Look[]): Look {
  return staff.find((look) => !shown.some((other) => sameLook(other, look)))
    ?? { avatar: next_default_avatar([...staff, ...shown].map((look) => look.avatar)), colour: next_manager_colour(shown.map((look) => look.colour)) };
}
export function addSticker(staff: readonly Look[]): Sticker {
  const stickers = stickerSheet.stickers ?? [];
  const added = sticker(nextLook(staff, stickers.map((one) => one.look)));
  stickerSheet.stickers = [...stickers, added];
  return added;
}
export function fillSheet(staff: readonly Look[]): void {
  if (stickerSheet.stickers) return;
  for (let i = 0; i < MOST_DESIGNS; i++) addSticker(staff);
}
export function removeSticker(id: string): void {
  stickerSheet.stickers = stickerSheet.stickers?.filter((one) => one.id !== id) ?? null;
}
export const stickerLook = (id: string): Look | null => stickerSheet.stickers?.find((one) => one.id === id)?.look ?? null;
export function changeSticker(id: string, look: Look): void {
  const changed = stickerSheet.stickers?.find((one) => one.id === id);
  if (changed) changed.look = { ...look };
}

/** The shop splits the ten in the same way: the first designs take the rest. */
export const copiesOf = (index: number, designs: number) => Math.floor(STICKERS_IN_ORDER / designs) + (index < STICKERS_IN_ORDER % designs ? 1 : 0);
