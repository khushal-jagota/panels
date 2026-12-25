import { get } from "svelte/store";
import { errorMessage } from "../ui";
import { pushIsOn, turnOnPush } from "../pushSubscription";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

/** What Chrome on Android gives the page when it can install it. No type library has it. */
type InstallPrompt = Event & { prompt(): Promise<{ outcome: "accepted" | "dismissed" }> };

const FIRST_DAY_KEY = "panels:first-day-in-this-browser";
const INSTALL = "install-phone-app";
const NOTIFY = "phone-notifications";

/** The app opened from the Home Screen. */
export const installed = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
export const installSteps = $state({ open: false });

let installPrompt = $state.raw<InstallPrompt | null>(null);

/** Chrome sends its event once, often before the app is on the screen. */
export function followInstallPrompt(): void {
  if (!/android/i.test(navigator.userAgent)) return;
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event as InstallPrompt; });
  window.addEventListener("appinstalled", () => { installPrompt = null; });
}

/** True from the second day on which this browser opens the app. */
export function usedOnAnotherDay(storage: Pick<Storage, "getItem" | "setItem">, today = new Date().toDateString()): boolean {
  const first = storage.getItem(FIRST_DAY_KEY);
  if (first === null) storage.setItem(FIRST_DAY_KEY, today);
  return first !== null && first !== today;
}

function show(id: string, card: SidebarCard | null): void {
  sidebarRequests.update(({ [id]: _, ...others }) => card ? { ...others, [id]: card } : others);
}

/** The invitation, in a phone's browser. Read it in an effect: Chrome's event can come later. */
export function inviteToInstall(closeSidebar: () => void): void {
  let before = false;
  try { before = usedOnAnotherDay(localStorage); } catch { /* Without storage, a closed card would come back. */ }
  const prompt = installPrompt;
  const card: SidebarCard = {
    id: INSTALL, kind: "step", size: "medium", picture: "add-iphone",
    title: "Keep it on your Home Screen", line: "Opens at once, full screen.",
    ...prompt
      // Chrome lets a page use its event once.
      ? { action: "Install", press: () => { installPrompt = null; void prompt.prompt(); } }
      : { action: "Show me how", press: () => { closeSidebar(); installSteps.open = true; } },
  };
  show(INSTALL, before && !installed() && (prompt || /iphone|ipod/i.test(navigator.userAgent)) ? card : null);
}

/** The offer of notifications, in the installed app while they are off. Call it again when `pushIsOn` changes. */
export function offerNotifications(on: boolean | null): void {
  if (get(sidebarRequests)[NOTIFY]?.phase) return;
  const card: SidebarCard = {
    id: NOTIFY, kind: "step", size: "slim", picture: "notifications", title: "Know when staff need you", action: "Turn on",
    running: "Allow it in the prompt", done: { title: "Notifications are on" }, press: () => void turnOn(card),
  };
  show(NOTIFY, on === false && installed() && Notification.permission !== "denied" ? card : null);
}

async function turnOn(card: SidebarCard): Promise<void> {
  show(NOTIFY, { ...card, phase: "running" });
  try {
    const answer = await turnOnPush();
    show(NOTIFY, answer === "granted" ? { ...card, phase: "done" } : answer === "denied" ? null : card);
  } catch (error) {
    console.error("Notifications did not turn on:", errorMessage(error));
    show(NOTIFY, { ...card, title: "Notifications did not turn on", action: "Try again" });
  }
}

/** The number on the icon. An iPhone shows it only if notifications are on. */
export function showWaiting(count: number): void {
  if (!installed() || !("setAppBadge" in navigator)) return;
  void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => undefined);
}
