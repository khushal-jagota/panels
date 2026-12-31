import { settingsHref } from "../settings/address";
import { chooseInSidebar, phonePlace } from "../pageMove/travel.svelte";
import { visit } from "../pageMove/visit";
import type { SidebarCard } from "../sidebarCards";
import type { UpdateStatus } from "./contracts";
import type { HomeMoveState } from "../../../../desktop/src/bridge";
import { appBridge } from "../../desktop/bridge";

const seen = $state<Record<string, string>>({});
const keyOf = (card: string) => `updates.${card}.seen`;
function closed(card: string): string {
  try { return seen[card] ?? localStorage.getItem(keyOf(card)) ?? ""; } catch { return ""; }
}
function close(card: string, value: string): void {
  seen[card] = value;
  try { localStorage.setItem(keyOf(card), value); } catch { /* Memory only. */ }
}

const LOOK_MILLISECONDS = 3_000;
/** The home of this computer is off because of its move. Only the app on that computer can know it. */
export const homeMove = $state<{ now: HomeMoveState | null }>({ now: null });
/** Looks while the home does not answer. An older app does not know the question. */
export function watchHomeMove(): () => void {
  const look = async () => { homeMove.now = await appBridge()?.homeMove?.() ?? null; };
  const timer = setInterval(() => void look(), LOOK_MILLISECONDS);
  void look();
  return () => { clearInterval(timer); homeMove.now = null; };
}
/** The card of a home that does not answer, when its move is the reason. */
export function movingHomeCard(card: SidebarCard): SidebarCard {
  if (!homeMove.now) return card;
  return homeMove.now.state === "moves"
    ? { ...card, title: "Regular Staff moves to its new folder", action: "More", line: "It is back in about a minute. Your work goes on after that." }
    : { ...card, title: "Regular Staff is off on this computer", action: "What to do", line: "Its move did not end. All your work is still here." };
}

/** The move of the home to its new folder went back. */
export function keptFolderCard(status?: UpdateStatus): SidebarCard | null {
  const kept = status?.kept_folder;
  if (!kept || closed("folder") === kept.id) return null;
  return { id: "kept-folder", kind: "news", size: "medium", picture: "update",
    title: "Your home kept its old folder",
    line: kept.again ? "The move did not work. All your work is here. The next update tries again."
      : "The move did not work two times. All your work is here. You need to do nothing.",
    close: () => close("folder", kept.id) };
}

/** A program on a Mac keeps its sign-in under the path of its folder, so a move can lose it. */
export function lostSignInCard(status?: UpdateStatus): SidebarCard | null {
  const lost = status?.lost_sign_ins ?? [];
  const id = `${status?.attempt?.attempt_id} ${lost.map(({ machine_id, account_id }) => machine_id + account_id).join(" ")}`;
  const [first, second] = lost;
  if (!first || closed("sign-ins") === id) return null;
  const place = ({ name, machine }: typeof first) => `${name} on ${machine}`;
  return { id: "lost-sign-ins", kind: "problem", size: "medium", picture: "connection-stopped",
    title: second ? `${lost.length} accounts are signed out` : "An account is signed out",
    line: !second ? place(first) : lost.length === 2 ? `${place(first)}, ${place(second)}` : `${place(first)}, and ${lost.length - 1} more`,
    action: "Sign in again", close: () => close("sign-ins", id),
    press: () => {
      const href = settingsHref("backends", first.machine_id);
      if (phonePlace.on) chooseInSidebar(href);
      else visit(href);
    } };
}
