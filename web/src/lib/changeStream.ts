import { checkReminders } from "./reminderNotifications";
import { ensureDebug } from "./debug";
import { queryClient } from "./queryClient";
import { refreshScreen, stopScreenRefresh } from "./resourceVersions/refresh";
import { RESOURCE_REFRESH_DEBOUNCE_MS } from "./resourceVersions/config";
import { retryLiveSocket, startLiveSocket, stopLiveSocket } from "./liveSocket";

// The first commit starts the deadline, so a sustained stream cannot keep the visible screen
// stale.
export const INVALIDATE_DEBOUNCE_MS = RESOURCE_REFRESH_DEBOUNCE_MS;

let flushTimer: number | null = null;
let started = false;

export function reconcileResources(): Promise<void> {
  if (flushTimer !== null) window.clearTimeout(flushTimer);
  flushTimer = null;
  if (started) ensureDebug().flushes += 1;
  return refreshScreen();
}

function scheduleScreenRefresh(): void {
  checkReminders();
  if (document.visibilityState === "hidden" || flushTimer !== null) return;
  flushTimer = window.setTimeout(flush, INVALIDATE_DEBOUNCE_MS);
}

function flush(): void {
  flushTimer = null;
  if (document.visibilityState === "hidden") return;
  void reconcileResources();
}

/**
 * The revision check finds what changed on tab return, so the cache library's re-read of every
 * query on focus is off.
 */
function onVisibilityChange(): void {
  if (document.visibilityState !== "visible") return;
  void reconcileResources();
}

export function startChangeStream(): void {
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", onVisibilityChange);
  startLiveSocket({
    ready: () => {
      checkReminders();
      ensureDebug().sseOpens += 1;
      // A connection just opened, so anything that changed while it was down is
      // still unseen: reconcile by refetching what is on screen.
      if (document.visibilityState === "hidden") return;
      void reconcileResources().then(() => {
        ensureDebug().sseReconciliations += 1;
      });
    },
    change: scheduleScreenRefresh,
    updateNeeded: () => {
      void queryClient.refetchQueries({ queryKey: ["updates"] });
    },
  });
}

export function retryChangeStream(): void {
  if (!started) return;
  void queryClient.refetchQueries({ queryKey: ["updates"] });
  retryLiveSocket();
}

export function stopChangeStream(): void {
  started = false;
  stopScreenRefresh();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  stopLiveSocket();
}
