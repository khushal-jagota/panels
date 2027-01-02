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
const META_RECORD = "meta";
const NAVIGATION_RECORD = "navigation";
const QUERY_RECORD_PREFIX = "q:";
const SAVE_DELAY_MS = 2_500;
const MAX_SAVE_WAIT_MS = 10_000;
const IDLE_TIMEOUT_MS = 2_000;
const READ_LIMIT_MS = 1_000;

// The main chunk's URL carries the build hash, so a copy saved by another build is not used.
const SCREENS_BUILD = import.meta.url;

type SavedSessionMeta = {
  build: string;
  queryHashes: string[];
};

type SavedSession = {
  build: string;
  queries: DehydratedState;
  navigation: NavigationPublication | null;
};

type IncrementalWrite = {
  meta?: SavedSessionMeta;
  navigation?: NavigationPublication | null;
  writeNavigation: boolean;
  queries: Array<{ hash: string; value: DehydratedState["queries"][number] }>;
  removedHashes: string[];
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

let dbPromise: Promise<IDBDatabase> | null = null;
let openDb: IDBDatabase | null = null;

function closeDatabase(): void {
  const db = openDb;
  openDb = null;
  dbPromise = null;
  if (db) {
    try {
      db.close();
    } catch {
    }
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (openDb) return Promise.resolve(openDb);
  if (dbPromise) return dbPromise;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      const db = request.result;
      if (dbPromise !== pending) {
        db.close();
        reject(new Error("Saved session database closed while opening"));
        return;
      }
      openDb = db;
      db.onversionchange = () => closeDatabase();
      db.onclose = () => {
        if (openDb === db) openDb = null;
        if (dbPromise === pending) dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      if (dbPromise === pending) dbPromise = null;
      reject(request.error);
    };
  });
  dbPromise = pending;
  return pending;
}

function idbGet<T>(store: IDBObjectStore, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function readSaved(): Promise<{ session: SavedSession; incremental: boolean } | null> {
  const database = await openDatabase();
  try {
    const tx = database.transaction(STORE);
    const store = tx.objectStore(STORE);
    const meta = await idbGet<SavedSessionMeta>(store, META_RECORD);
    if (meta && meta.build === SCREENS_BUILD && Array.isArray(meta.queryHashes)) {
      const [navigation, ...entries] = await Promise.all([
        idbGet<NavigationPublication | null>(store, NAVIGATION_RECORD),
        ...meta.queryHashes.map((hash) => idbGet<DehydratedState["queries"][number]>(store, QUERY_RECORD_PREFIX + hash)),
      ]);
      const queries = entries.filter((entry): entry is DehydratedState["queries"][number] => entry !== undefined);
      return {
        incremental: true,
        session: {
          build: meta.build,
          queries: { mutations: [], queries },
          navigation: navigation ?? null,
        },
      };
    }
    const legacy = await idbGet<SavedSession>(store, RECORD);
    return legacy ? { incremental: false, session: legacy } : null;
  } catch (error) {
    closeDatabase();
    throw error;
  }
}

async function writeIncremental(patch: IncrementalWrite): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      let completed = false;
      const done = () => {
        if (completed) return;
        completed = true;
        resolve();
      };
      transaction.oncomplete = done;
      transaction.onerror = () => reject(transaction.error);
      for (const { hash, value } of patch.queries) {
        store.put(value, QUERY_RECORD_PREFIX + hash);
      }
      if (typeof store.delete === "function") {
        for (const hash of patch.removedHashes) {
          store.delete(QUERY_RECORD_PREFIX + hash);
        }
      }
      if (patch.writeNavigation) {
        store.put(patch.navigation ?? null, NAVIGATION_RECORD);
      }
      if (patch.meta) {
        store.put(patch.meta, META_RECORD);
      }
    });
  } catch (error) {
    closeDatabase();
    throw error;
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
let idleHandle: number | undefined;
let dirty = false;
let firstDirtyAt: number | null = null;
let detachLifecycle: (() => void) | undefined;
let unsubscribeCache: (() => void) | undefined;
const dirtyQueries = new Set<string>();
const removedQueries = new Set<string>();
const savedHashes = new Set<string>();
let navigationDirty = false;
let metaWritten = false;

function cancelIdle(): void {
  if (idleHandle === undefined) return;
  if (typeof cancelIdleCallback === "function") cancelIdleCallback(idleHandle);
  idleHandle = undefined;
}

function attachLifecycleFlush(): void {
  detachLifecycle?.();
  if (typeof window === "undefined" && typeof document === "undefined") return;
  const onPageHide = () => {
    if (dirty) saveNow();
  };
  const onVisibilityChange = () => {
    if (dirty && typeof document !== "undefined" && document.visibilityState === "hidden") saveNow();
  };
  if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange);
  detachLifecycle = () => {
    if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange);
    detachLifecycle = undefined;
  };
}

function scheduleIdleSave(): void {
  saveTimer = undefined;
  if (!client || !dirty) return;
  if (typeof requestIdleCallback === "function") {
    cancelIdle();
    idleHandle = requestIdleCallback(() => {
      idleHandle = undefined;
      saveNow();
    }, { timeout: IDLE_TIMEOUT_MS });
  } else {
    saveNow();
  }
}

function scheduleSave(): void {
  if (!client) return;
  dirty = true;
  const now = Date.now();
  if (firstDirtyAt === null) firstDirtyAt = now;
  const remaining = MAX_SAVE_WAIT_MS - (now - firstDirtyAt);
  cancelIdle();
  clearTimeout(saveTimer);
  if (remaining <= 0) {
    saveNow();
    return;
  }
  saveTimer = setTimeout(scheduleIdleSave, Math.min(SAVE_DELAY_MS, remaining));
}

function saveNow(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  cancelIdle();
  if (!client || !dirty) return;
  dirty = false;
  firstDirtyAt = null;

  const queriesToWrite: Array<{ hash: string; value: DehydratedState["queries"][number] }> = [];
  const hashesToRemove: string[] = [];
  let metaChanged = !metaWritten;

  if (dirtyQueries.size > 0) {
    const batch = new Set(dirtyQueries);
    dirtyQueries.clear();
    const dehydrated = dehydrate(client, {
      shouldDehydrateQuery: (query) => batch.has(query.queryHash) && savedForNextLaunch(query),
    });
    const written = new Set<string>();
    for (const entry of dehydrated.queries) {
      written.add(entry.queryHash);
      queriesToWrite.push({ hash: entry.queryHash, value: entry });
      if (!savedHashes.has(entry.queryHash)) {
        savedHashes.add(entry.queryHash);
        metaChanged = true;
      }
    }
    for (const hash of batch) {
      if (!written.has(hash) && savedHashes.delete(hash)) {
        hashesToRemove.push(hash);
        metaChanged = true;
      }
    }
  }

  if (removedQueries.size > 0) {
    for (const hash of removedQueries) {
      if (savedHashes.delete(hash)) {
        hashesToRemove.push(hash);
        metaChanged = true;
      }
    }
    removedQueries.clear();
  }

  const writeNavigation = navigationDirty;
  navigationDirty = false;

  if (queriesToWrite.length === 0 && hashesToRemove.length === 0 && !writeNavigation && !metaChanged) return;
  if (metaChanged) metaWritten = true;

  void writeIncremental({
    meta: metaChanged ? { build: SCREENS_BUILD, queryHashes: [...savedHashes] } : undefined,
    navigation: writeNavigation ? latestNavigation : undefined,
    writeNavigation,
    queries: queriesToWrite,
    removedHashes: hashesToRemove,
  }).catch(() => undefined);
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
  saveTimer = undefined;
  cancelIdle();
  dirty = false;
  firstDirtyAt = null;
  dirtyQueries.clear();
  removedQueries.clear();
  savedHashes.clear();
  navigationDirty = false;
  metaWritten = false;
  detachLifecycle?.();
  unsubscribeCache?.();
  unsubscribeCache = undefined;
  client = undefined;
  closeDatabase();
}

/** Call before the screens mount. */
export async function restoreSavedSession(queryClient: QueryClient): Promise<void> {
  if (!inDesktopApp() && !installedOnPhone()) return;
  client = queryClient;
  attachLifecycleFlush();
  const limit = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_LIMIT_MS));
  const loaded = await Promise.race([readSaved().catch(() => null), limit]);
  const saved = loaded?.session ?? null;
  if (saved && saved.build === SCREENS_BUILD) {
    try {
      hydrate(queryClient, saved.queries);
      for (const { queryHash } of saved.queries.queries) {
        const query = queryClient.getQueryCache().get(queryHash);
        if (!query) continue;
        unrefreshed.set(queryHash, query.state.dataUpdatedAt);
        query.invalidate();
        if (loaded?.incremental) savedHashes.add(queryHash);
        else dirtyQueries.add(queryHash);
      }
      if (loaded?.incremental) metaWritten = true;
      followRestoredReads(queryClient);
      if (saved.navigation) {
        savedNavigation = Object.freeze({ ...saved.navigation, publicationId: 0, admissionToken: "saved-session" });
        latestNavigation = saved.navigation;
        savedNavigationOnScreen.set(true);
        if (!loaded?.incremental) navigationDirty = true;
      }
    } catch {
    }
  }
  // A session that only fails keeps the saved copy as it was.
  unsubscribeCache?.();
  unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success" && event.query.meta?.resourceBody === true) {
      dirtyQueries.add(event.query.queryHash);
      removedQueries.delete(event.query.queryHash);
      scheduleSave();
    } else if (event.type === "removed" && savedHashes.has(event.query.queryHash)) {
      dirtyQueries.delete(event.query.queryHash);
      removedQueries.add(event.query.queryHash);
      scheduleSave();
    }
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
  navigationDirty = true;
  scheduleSave();
}
