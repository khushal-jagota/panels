import { visit } from "../pageMove/visit";
import { settingsHref } from "../settings/address";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

const DAY = 86_400_000;
const FIRST_SHOWN_KEY = "panels:stickers-offered";
const ID = "order-stickers";

/** How long the card can still show, in ms. Zero means not now. */
export function offerTimeLeft({ now, oldestManager, managers, shownAt }: { now: number; oldestManager: number; managers: number; shownAt: number | null }): number {
  if (shownAt !== null && now < shownAt + 60 * DAY) return Math.max(0, shownAt + DAY - now);
  return managers >= 2 && now >= oldestManager + 14 * DAY ? DAY : 0;
}

const shownAt = (): number | null => {
  try { return Number(localStorage.getItem(FIRST_SHOWN_KEY)) || null; } catch { return null; }
};
/** Call when the card is on screen. A card that waits behind another one does not use up its day. */
export function stickerOfferShown(card: SidebarCard | null, now = Date.now()): void {
  const last = shownAt();
  if (card?.id !== ID || (last !== null && now < last + DAY)) return;
  try { localStorage.setItem(FIRST_SHOWN_KEY, String(now)); } catch { /* Then it shows again at the next start. */ }
}

export function offerStickers(managers: readonly { created_at: number }[], dismiss: (card: SidebarCard) => void): void {
  const left = offerTimeLeft({ now: Date.now(), oldestManager: Math.min(...managers.map((one) => one.created_at)) * 1000, managers: managers.length, shownAt: shownAt() });
  if (left === 0) return;
  const card: SidebarCard = {
    id: ID, kind: "offer", size: "medium", picture: "stickers", title: "Your staff, on real stickers", action: "Pick five",
    press: () => { dismiss(card); visit(settingsHref("stickers")); },
  };
  sidebarRequests.update((requests) => ({ ...requests, [ID]: card }));
  setTimeout(() => sidebarRequests.update(({ [ID]: _, ...others }) => others), left);
}
