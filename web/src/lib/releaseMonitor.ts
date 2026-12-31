import { isAppProtocol } from "../../../server/shared/appAddress";
import { pageMeta } from './pageMeta';
import { bothNames } from "../../../server/shared/renamedHeaders";
import { clientFetch, clientIdentityHeaders } from "./clientIdentity";
import { writable } from "svelte/store";
import { selfImprovingStaffIsShown } from "./memory/shown";
import { forgetStart, startedFromSaved } from "./phone/savedStart";
import { prepareUpdateScreenReplacement } from "./updates/handoff";

export type ReleaseSnapshot = {
  pageBehindServer: boolean;
  reloadRequested: boolean;
};

type MetaResponse = {
  app_sha?: unknown;
  self_improving_staff_is_shown?: unknown;
};

type ReleaseDocument = Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
type ReleaseWindow = Pick<Window, "addEventListener" | "removeEventListener">;

type ReleaseMonitorOptions = {
  bootSha: string | null;
  document: ReleaseDocument;
  window: ReleaseWindow;
  fetchMeta?: typeof fetch;
  reload?: () => void;
  /** The page came from a saved copy, so it takes the release of the server without a press. */
  startedFromSaved?: boolean;
};

export function readBootAppSha(document: Pick<Document, "querySelector">): string | null {
  const value = pageMeta('app-sha')?.content.trim();
  return value || null;
}

export function createReleaseMonitor(options: ReleaseMonitorOptions) {
  const fetchMeta = options.fetchMeta ?? clientFetch;
  const reload = options.reload ?? (() => window.location.reload());
  let snapshot: ReleaseSnapshot = {
    pageBehindServer: false,
    reloadRequested: false
  };
  let started = false;
  let reloadStarted = false;
  let checkInFlight: Promise<boolean> | null = null;
  const subscribers = new Set<(value: ReleaseSnapshot) => void>();

  function publish(update: Partial<ReleaseSnapshot>): void {
    // Publish only a change: the status read that feeds this monitor also reads it.
    if (Object.entries(update).every(([key, value]) => snapshot[key as keyof ReleaseSnapshot] === value)) return;
    snapshot = { ...snapshot, ...update };
    for (const subscriber of subscribers) subscriber(snapshot);
  }

  function reloadIfReady(): void {
    // The native process verifies and selects desktop screens before their reload.
    if (typeof location !== "undefined" && isAppProtocol(location.protocol)) return;
    if (
      !reloadStarted &&
      snapshot.reloadRequested &&
      snapshot.pageBehindServer
    ) {
      reloadStarted = true;
      void prepareUpdateScreenReplacement().then(() => forgetStart().catch(() => undefined)).then(reload).catch(() => {
        // Keep the existing screens and their inputs if the handoff cannot be saved.
        reloadStarted = false;
      });
    }
  }

  function observeRunningSha(appSha: string): boolean {
    const pageBehindServer = appSha !== options.bootSha;
    if (!pageBehindServer) reloadStarted = false;
    if (pageBehindServer && !snapshot.pageBehindServer) void forgetStart();
    publish({ pageBehindServer, reloadRequested: pageBehindServer && (snapshot.reloadRequested || options.startedFromSaved === true) });
    return pageBehindServer;
  }

  function observeAppSha(appSha: string | null): void {
    if (!options.bootSha || !appSha) return;
    observeRunningSha(appSha);
    reloadIfReady();
  }

  function check(): Promise<boolean> {
    if (checkInFlight) return checkInFlight;
    checkInFlight = (async () => {
      try {
        const response = await fetchMeta("/api/meta", { cache: "no-store" });
        if (!response.ok) return false;
        const meta = (await response.json()) as MetaResponse;
        selfImprovingStaffIsShown.set(meta.self_improving_staff_is_shown === true);
        if (options.bootSha && typeof meta.app_sha === "string") return !observeRunningSha(meta.app_sha);
        return options.bootSha === null;
      } catch {
        return false;
      } finally {
        checkInFlight = null;
      }
    })();
    return checkInFlight;
  }

  async function checkThenReloadIfReady(): Promise<void> {
    await check();
    reloadIfReady();
  }

  function onVisibilityChange(): void {
    if (options.document.visibilityState === "visible") void checkThenReloadIfReady();
  }

  function onPageShow(): void {
    void checkThenReloadIfReady();
  }

  function start(): void {
    if (started) return;
    started = true;
    options.document.addEventListener("visibilitychange", onVisibilityChange);
    options.window.addEventListener("pageshow", onPageShow);
    void checkThenReloadIfReady();
  }

  function stop(): void {
    if (!started) return;
    started = false;
    options.document.removeEventListener("visibilitychange", onVisibilityChange);
    options.window.removeEventListener("pageshow", onPageShow);
  }

  function requestReload(): void {
    if (!snapshot.pageBehindServer) return;
    publish({ reloadRequested: true });
    void checkThenReloadIfReady();
  }

  function subscribe(subscriber: (value: ReleaseSnapshot) => void): () => void {
    subscribers.add(subscriber);
    subscriber(snapshot);
    return () => subscribers.delete(subscriber);
  }

  return { start, stop, check, requestReload, subscribe, observeAppSha };
}

// One monitor for the whole app. ShellStatus is mounted once per breakpoint and both
// mounts stay in the DOM, so a monitor owned by the component would poll twice and
// hold two independent reload requests.
export const releaseState = writable<ReleaseSnapshot>({
  pageBehindServer: false,
  reloadRequested: false
});

let sharedMonitor: ReturnType<typeof createReleaseMonitor> | null = null;
let sharedBootSha: string | null = null;
let unsubscribeShared: (() => void) | null = null;

export function startReleaseMonitor(): void {
  if (sharedMonitor) return;
  sharedBootSha = readBootAppSha(document);
  const monitor = createReleaseMonitor({ bootSha: sharedBootSha, document, window, startedFromSaved });
  sharedMonitor = monitor;
  unsubscribeShared = monitor.subscribe((value) => releaseState.set(value));
  monitor.start();
}

export function stopReleaseMonitor(): void {
  if (!sharedMonitor) return;
  sharedMonitor.stop();
  unsubscribeShared?.();
  unsubscribeShared = null;
  sharedMonitor = null;
  sharedBootSha = null;
}

export function requestReleaseReload(): void {
  sharedMonitor?.requestReload();
}

export async function mutationHeaders(headers?: HeadersInit): Promise<Record<string, string>> {
  const result = clientIdentityHeaders(new Headers(headers));
  if (sharedBootSha) result["X-Regular-Staff-App-SHA"] = sharedBootSha;
  return bothNames(result);
}

export function observeRunningAppSha(appSha: string | null): void {
  sharedMonitor?.observeAppSha(appSha);
}
