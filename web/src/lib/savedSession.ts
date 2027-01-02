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

type SavedQueryRecord = {
  build: string;
  query: DehydratedState["queries"][number];
};

type SavedNavigationRecord = {
  build: string;
  value: NavigationPublication | null;
};

type SavedSession = {
  build: string;
  queries: DehydratedState;
  navigation: NavigationPublication | null;
};

type IncrementalWrite = {
  clearStore: boolean;
  navigation?: NavigationPublication | null;
  writeNavigation: boolean;
  queries: Array<{ hash: string; value: DehydratedState["queries"][number] }>;
  removedHashes: string[];
};

type IncrementalWriteResult = {
  skipped: boolean;
  queryHashes: string[];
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
      const [navigationRecord, ...entries] = await Promise.all([
        idbGet<SavedNavigationRecord | NavigationPublication | null>(store, NAVIGATION_RECORD),
        ...meta.queryHashes.map((hash) => idbGet<SavedQueryRecord>(store, QUERY_RECORD_PREFIX + hash)),
      ]);
      const queries: DehydratedState["queries"] = [];
      for (const entry of entries) {
        if (entry && typeof entry === "object" && entry.build === SCREENS_BUILD && entry.query) {
          queries.push(entry.query);
        }
      }
      const navigation =
        navigationRecord && typeof navigationRecord === "object" && "build" in navigationRecord
          ? navigationRecord.build === SCREENS_BUILD
            ? navigationRecord.value
            : null
          : null;
      return {
        incremental: true,
        session: {
          build: meta.build,
          queries: { mutations: [], queries },
          navigation,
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

async function writeIncremental(patch: IncrementalWrite): Promise<IncrementalWriteResult> {
  const database = await openDatabase();
  try {
    return await new Promise<IncrementalWriteResult>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      let completed = false;
      let outcome: IncrementalWriteResult = { skipped: false, queryHashes: [] };
      const done = () => {
        if (completed) return;
        completed = true;
        resolve(outcome);
      };
      transaction.oncomplete = done;
      transaction.onerror = () => reject(transaction.error ?? new Error("Saved session write failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("Saved session write aborted"));

      const applyWrite = (existingMeta: SavedSessionMeta | undefined) => {
        if (!patch.clearStore && existingMeta && existingMeta.build !== SCREENS_BUILD) {
          outcome = { skipped: true, queryHashes: [] };
          done();
          return;
        }
        if (patch.clearStore && typeof store.clear === "function") {
          store.clear();
        }
        const merged = new Set<string>(
          !patch.clearStore && existingMeta?.build === SCREENS_BUILD && Array.isArray(existingMeta.queryHashes)
            ? existingMeta.queryHashes
            : [],
        );
        for (const { hash, value } of patch.queries) {
          store.put({ build: SCREENS_BUILD, query: value } satisfies SavedQueryRecord, QUERY_RECORD_PREFIX + hash);
          merged.add(hash);
        }
        for (const hash of patch.removedHashes) {
          merged.delete(hash);
          if (typeof store.delete === "function") {
            store.delete(QUERY_RECORD_PREFIX + hash);
          }
        }
        if (patch.writeNavigation) {
          store.put(
            { build: SCREENS_BUILD, value: patch.navigation ?? null } satisfies SavedNavigationRecord,
            NAVIGATION_RECORD,
          );
        }
        const nextHashes = [...merged];
        const prevHashes =
          !patch.clearStore && existingMeta?.build === SCREENS_BUILD && Array.isArray(existingMeta.queryHashes)
            ? existingMeta.queryHashes
            : null;
        const metaChanged =
          patch.clearStore ||
          prevHashes === null ||
          prevHashes.length !== nextHashes.length ||
          nextHashes.some((hash, index) => hash !== prevHashes[index]);
        if (metaChanged) {
          store.put({ build: SCREENS_BUILD, queryHashes: nextHashes } satisfies SavedSessionMeta, META_RECORD);
        }
        outcome = { skipped: false, queryHashes: nextHashes };
      };

      if (patch.clearStore) {
        applyWrite(undefined);
      } else {
        const metaReq = store.get(META_RECORD);
        metaReq.onsuccess = () => applyWrite(metaReq.result as SavedSessionMeta | undefined);
        metaReq.onerror = () => reject(metaReq.error ?? new Error("Saved session meta read failed"));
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
let needsClear = true;
let writeInFlight = false;
let writeSessionToken = 0;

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
  if (writeInFlight) return;
  dirty = false;
  firstDirtyAt = null;

  const clearStore = needsClear;
  const dirtySnapshot = new Set(dirtyQueries);
  const removedSnapshot = new Set(removedQueries);
  const navSnapshot = navigationDirty;
  dirtyQueries.clear();
  removedQueries.clear();
  navigationDirty = false;

  const queriesToWrite: Array<{ hash: string; value: DehydratedState["queries"][number] }> = [];
  const hashesToRemove: string[] = [];
  let nextHashes: Set<string>;
  let metaChanged: boolean;
  let writeNavigation: boolean;

  if (clearStore) {
    const dehydrated = dehydrate(client, { shouldDehydrateQuery: savedForNextLaunch });
    nextHashes = new Set<string>();
    for (const entry of dehydrated.queries) {
      nextHashes.add(entry.queryHash);
      queriesToWrite.push({ hash: entry.queryHash, value: entry });
    }
    metaChanged = true;
    writeNavigation = true;
  } else {
    nextHashes = new Set(savedHashes);
    metaChanged = !metaWritten;
    if (dirtySnapshot.size > 0) {
      const dehydrated = dehydrate(client, {
        shouldDehydrateQuery: (query) => dirtySnapshot.has(query.queryHash) && savedForNextLaunch(query),
      });
      const written = new Set<string>();
      for (const entry of dehydrated.queries) {
        written.add(entry.queryHash);
        queriesToWrite.push({ hash: entry.queryHash, value: entry });
        if (!nextHashes.has(entry.queryHash)) {
          nextHashes.add(entry.queryHash);
          metaChanged = true;
        }
      }
      for (const hash of dirtySnapshot) {
        if (!written.has(hash) && nextHashes.delete(hash)) {
          hashesToRemove.push(hash);
          metaChanged = true;
        }
      }
    }
    if (removedSnapshot.size > 0) {
      for (const hash of removedSnapshot) {
        if (nextHashes.delete(hash)) {
          hashesToRemove.push(hash);
          metaChanged = true;
        }
      }
    }
    writeNavigation = navSnapshot;
  }

  if (!clearStore && queriesToWrite.length === 0 && hashesToRemove.length === 0 && !writeNavigation && !metaChanged) return;

  const token = writeSessionToken;
  writeInFlight = true;
  void writeIncremental({
    clearStore,
    navigation: writeNavigation ? latestNavigation : undefined,
    writeNavigation,
    queries: queriesToWrite,
    removedHashes: hashesToRemove,
  })
    .then((result) => {
      if (token !== writeSessionToken) return;
      if (!result.skipped) {
        savedHashes.clear();
        for (const hash of result.queryHashes) savedHashes.add(hash);
        if (metaChanged || result.queryHashes.length > 0) metaWritten = true;
        needsClear = false;
      }
      writeInFlight = false;
      if (dirty && !saveTimer && idleHandle === undefined) saveNow();
    })
    .catch(() => {
      if (token !== writeSessionToken) return;
      for (const hash of dirtySnapshot) {
        if (!removedQueries.has(hash)) dirtyQueries.add(hash);
      }
      for (const hash of removedSnapshot) {
        if (!dirtyQueries.has(hash)) removedQueries.add(hash);
      }
      if (navSnapshot) navigationDirty = true;
      dirty = true;
      writeInFlight = false;
    });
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
  needsClear = true;
  writeInFlight = false;
  writeSessionToken += 1;
  detachLifecycle?.();
  unsubscribeCache?.();
  unsubscribeCache = undefined;
  client = undefined;
  closeDatabase();
}

/** Call before the screens mount. */
export async function restoreSavedSession(queryClient: QueryClient): Promise<void> {
  if (!inDesktopApp() && !installedOnPhone()) return;
  writeSessionToken += 1;
  writeInFlight = false;
  dirty = false;
  firstDirtyAt = null;
  dirtyQueries.clear();
  removedQueries.clear();
  savedHashes.clear();
  navigationDirty = false;
  metaWritten = false;
  needsClear = true;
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
      if (loaded?.incremental) {
        metaWritten = true;
        needsClear = false;
      }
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
    } else if (event.type === "removed") {
      dirtyQueries.delete(event.query.queryHash);
      if (savedHashes.has(event.query.queryHash)) removedQueries.add(event.query.queryHash);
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
