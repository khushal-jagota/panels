// The native side must delete this saved database when the person changes server, or one server's
// data would show under another.
import { isAppProtocol } from "../../../server/shared/appAddress";
import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/svelte-query";
import { derived, writable, type Readable } from "svelte/store";
import { installedOnPhone } from "./phone/isInstalled";
import type { NavigationPublication } from "./navigation/publication";

const DATABASE = "panels-saved-session";
const STORE = "saved";
const RECORD = "last";
const SAVE_DELAY_MS = 1_000;
const READ_LIMIT_MS = 1_000;

// The main chunk's URL carries the build hash, so a copy saved by another build is not used.
const SCREENS_BUILD = import.meta.url;

type SavedSession = {
  build: string;
  queries: DehydratedState;
  navigation: NavigationPublication | null;
};

export function inDesktopApp(): boolean {
  return typeof location !== "undefined" && isAppProtocol(location.protocol);
}

/**
 * A read whose refetch failed keeps its data, and so does the saved copy: an offline session must
 * not erase the last good one.
 */
function savedForNextLaunch(query: Query): boolean {
  return query.state.data !== undefined && query.meta?.resourceBody === true && query.meta?.savedForNextLaunch !== false;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readSaved(): Promise<SavedSession | null> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(STORE).objectStore(STORE).get(RECORD);
      request.onsuccess = () => resolve((request.result as SavedSession | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function writeSaved(session: SavedSession): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).put(session, RECORD);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

const unrefreshed = new Map<string, number>();
const restoredReadOnScreen = writable(false);
let savedNavigation: NavigationPublication | undefined;
const savedNavigationOnScreen = writable(false);

export const savedSessionOnScreen: Readable<boolean> = derived(
  [restoredReadOnScreen, savedNavigationOnScreen],
  ([reads, navigation]) => reads || navigation
);

let client: QueryClient | undefined;
let latestNavigation: NavigationPublication | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(): void {
  if (saveTimer !== undefined) return;
  saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
}

function saveNow(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!client) return;
  const session: SavedSession = {
    build: SCREENS_BUILD,
    queries: dehydrate(client, { shouldDehydrateQuery: savedForNextLaunch }),
    navigation: latestNavigation,
  };
  void writeSaved(session).catch(() => undefined);
}

function followRestoredReads(queryClient: QueryClient): void {
  const cache = queryClient.getQueryCache();
  const update = () => {
    for (const [hash, savedAt] of unrefreshed) {
      const query = cache.get(hash);
      if (!query || query.state.dataUpdatedAt !== savedAt) unrefreshed.delete(hash);
    }
    restoredReadOnScreen.set([...unrefreshed.keys()].some((hash) => cache.get(hash)?.isActive() === true));
    if (unrefreshed.size === 0) stop();
  };
  const stop = cache.subscribe(update);
  update();
}

/** After Remove, a late save must not bring the data back. */
export function stopSavingSession(): void {
  clearTimeout(saveTimer);
  client = undefined;
}

/** Call before the screens mount. */
export async function restoreSavedSession(queryClient: QueryClient): Promise<void> {
  if (!inDesktopApp() && !installedOnPhone()) return;
  client = queryClient;
  const limit = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_LIMIT_MS));
  const saved = await Promise.race([readSaved().catch(() => null), limit]);
  if (saved && saved.build === SCREENS_BUILD) {
    try {
      hydrate(queryClient, saved.queries);
      for (const { queryHash } of saved.queries.queries) {
        const query = queryClient.getQueryCache().get(queryHash);
        if (!query) continue;
        unrefreshed.set(queryHash, query.state.dataUpdatedAt);
        query.invalidate();
      }
      followRestoredReads(queryClient);
      if (saved.navigation) {
        savedNavigation = Object.freeze({ ...saved.navigation, publicationId: 0, admissionToken: "saved-session" });
        latestNavigation = saved.navigation;
        savedNavigationOnScreen.set(true);
      }
    } catch {
    }
  }
  // A session that only fails keeps the saved copy as it was.
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success" && event.query.meta?.resourceBody === true) scheduleSave();
  });
}

export function savedNavigationView(): NavigationPublication | undefined {
  return savedNavigation;
}

export function noteNavigationView(publication: NavigationPublication | undefined, current: boolean): void {
  if (!client || !publication || publication === savedNavigation) return;
  savedNavigationOnScreen.set(false);
  if (!current) return;
  latestNavigation = publication;
  scheduleSave();
}
