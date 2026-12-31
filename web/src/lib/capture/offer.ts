import { dismissedCard, sidebarRequests, type SidebarCard } from "../sidebarCards";
import { point } from "./pointing.svelte";
import { canPoint } from "./window";

export const POINT_CARD = "point";
const CARD: SidebarCard = {
  id: POINT_CARD, kind: "offer", last: true, size: "medium", picture: "point", title: "Show your staff what you mean", action: "Try it",
  press: () => { void point(); },
};
const leave = () => sidebarRequests.update(({ [POINT_CARD]: _, ...others }) => others);

export function offerPointing(now: boolean): void {
  if (now && canPoint()) sidebarRequests.update(requests => ({ ...requests, [POINT_CARD]: CARD }));
  else leave();
}

/** The first picture is on its way, so the offer has done its work on this device. */
export function pointingKnown(): void {
  try { localStorage.setItem(dismissedCard(POINT_CARD), "1"); } catch { /* Then the card shows again at the next start. */ }
  leave();
}
