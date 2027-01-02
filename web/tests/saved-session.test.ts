// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/phone/isInstalled", () => ({ installedOnPhone: () => true }));

type FakeDb = {
  closed: boolean;
  onversionchange: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  close: ReturnType<typeof vi.fn>;
  transaction: ReturnType<typeof vi.fn>;
};

function installFakeIndexedDb() {
  const store = new Map<string, unknown>();
  const dbs: FakeDb[] = [];
  let openCalls = 0;
  let putCalls = 0;
  let writeTxCalls = 0;
  let clearCalls = 0;
  let failNextWrite = false;
  let holdWriteCompletion = false;
  const pendingCompletions: Array<() => void> = [];
  const putKeys: string[] = [];

  const open = vi.fn(() => {
    openCalls += 1;
    const req: {
      result?: FakeDb;
      error?: unknown;
      onupgradeneeded: (() => void) | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    } = { onupgradeneeded: null, onsuccess: null, onerror: null };

    const db: FakeDb = {
      closed: false,
      onversionchange: null,
      onclose: null,
      close: vi.fn(() => {
        db.closed = true;
      }),
      transaction: vi.fn((_name: string, mode?: string) => {
        const isWrite = mode === "readwrite";
        const willFail = isWrite && failNextWrite;
        if (isWrite) {
          writeTxCalls += 1;
          failNextWrite = false;
        }
        const staged = new Map(store);
        let stagedCleared = false;
        let completeScheduled = false;
        const finish = () => {
          if (willFail) {
            tx.error = new Error("Simulated IDB write failure");
            tx.onerror?.();
            return;
          }
          if (stagedCleared) store.clear();
          for (const [k, v] of staged) store.set(k, v);
          for (const k of [...store.keys()]) {
            if (!staged.has(k)) store.delete(k);
          }
          tx.oncomplete?.();
        };
        const scheduleComplete = () => {
          if (completeScheduled) return;
          completeScheduled = true;
          if (isWrite && holdWriteCompletion) {
            pendingCompletions.push(finish);
          } else {
            queueMicrotask(finish);
          }
        };
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          error: unknown;
          objectStore: () => {
            get: (key: string) => {
              result?: unknown;
              error?: unknown;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            };
            put: (value: unknown, key: string) => void;
            delete: (key: string) => void;
            clear: () => void;
          };
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          objectStore: () => ({
            get: (key: string) => {
              const getReq = {
                result: store.get(key),
                error: null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              };
              queueMicrotask(() => getReq.onsuccess?.());
              return getReq;
            },
            put: (value: unknown, key: string) => {
              putCalls += 1;
              putKeys.push(key);
              staged.set(key, value);
              scheduleComplete();
            },
            delete: (key: string) => {
              staged.delete(key);
              scheduleComplete();
            },
            clear: () => {
              clearCalls += 1;
              stagedCleared = true;
              staged.clear();
              scheduleComplete();
            },
          }),
        };
        return tx;
      }),
    };
    dbs.push(db);
    req.result = db;
    queueMicrotask(() => req.onsuccess?.());
    return req;
  });

  vi.stubGlobal("indexedDB", { open });
  return {
    store,
    dbs,
    open,
    putKeys,
    pendingCompletions,
    set failNextWrite(v: boolean) { failNextWrite = v; },
    set holdWriteCompletion(v: boolean) { holdWriteCompletion = v; },
    get openCalls() { return openCalls; },
    get putCalls() { return putCalls; },
    get writeTxCalls() { return writeTxCalls; },
    get clearCalls() { return clearCalls; },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe("savedSession", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(async () => {
    const mod = await import("../src/lib/savedSession");
    mod.stopSavingSession();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reuses one IDBDatabase connection, debounces saves via requestIdleCallback, and closes on stop/versionchange", async () => {
    const idb = installFakeIndexedDb();
    let idleCallback: (() => void) | null = null;
    const requestIdleCallbackMock = vi.fn((cb: () => void) => {
      idleCallback = cb;
      return 42;
    });
    const cancelIdleCallbackMock = vi.fn(() => {
      idleCallback = null;
    });
    vi.stubGlobal("requestIdleCallback", requestIdleCallbackMock);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallbackMock);

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);
    expect(idb.openCalls).toBe(1);
    expect(idb.dbs[0].closed).toBe(false);

    // Burst of live updates within debounce window should coalesce into a single save
    client.setQueryData(["item", 1], { v: 1 });
    client.setQueryData(["item", 1], { v: 2 });
    vi.advanceTimersByTime(1_500);
    client.setQueryData(["item", 1], { v: 3 });
    vi.advanceTimersByTime(2_000);
    expect(requestIdleCallbackMock).not.toHaveBeenCalled();
    expect(idb.putCalls).toBe(0);

    // Completing the 2,500ms debounce schedules requestIdleCallback
    vi.advanceTimersByTime(500);
    expect(requestIdleCallbackMock).toHaveBeenCalledTimes(1);
    expect(idb.putCalls).toBe(0);

    // Running idle callback writes using the SAME open DB connection
    idleCallback!();
    await flushMicrotasks();
    expect(idb.writeTxCalls).toBe(1);
    expect(idb.openCalls).toBe(1);
    expect(idb.dbs[0].closed).toBe(false);

    // onversionchange closes the cached DB; next write opens a fresh one and writes ONLY the changed query
    const putsBefore = idb.putCalls;
    idb.dbs[0].onversionchange?.(new Event("versionchange"));
    expect(idb.dbs[0].closed).toBe(true);

    client.setQueryData(["item", 1], { v: 4 });
    vi.advanceTimersByTime(2_500);
    idleCallback!();
    await flushMicrotasks();
    expect(idb.openCalls).toBe(2);
    expect(idb.writeTxCalls).toBe(2);
    expect(idb.putCalls - putsBefore).toBe(1);

    // stopSavingSession closes the cached DB and cancels pending work
    client.setQueryData(["item", 1], { v: 5 });
    stopSavingSession();
    expect(idb.dbs[1].closed).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(idb.writeTxCalls).toBe(2);
  });

  it("flushes pending dirty state immediately on pagehide and visibilitychange(hidden)", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 7));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    client.setQueryData(["item", 1], { v: 1 });
    client.setQueryData(["item", 1], { v: 2 });
    expect(idb.writeTxCalls).toBe(0);

    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.writeTxCalls).toBe(1);

    // Second pagehide with no new changes should not write again
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.writeTxCalls).toBe(1);

    // visibilitychange to hidden flushes dirty state
    client.setQueryData(["item", 1], { v: 3 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.writeTxCalls).toBe(2);
  });

  it("writes only the single changed query when 64 queries are cached and restores all of them", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    for (let i = 0; i < 64; i++) {
      client.setQueryData(["item", i], { id: i, v: 1 });
    }
    vi.advanceTimersByTime(2_500);
    await flushMicrotasks();
    expect(idb.writeTxCalls).toBe(1);

    // Now update just 1 of the 64 queries: only 1 IDB put should happen (not 64 + meta)
    const putsAfterInitial = idb.putCalls;
    idb.putKeys.length = 0;
    client.setQueryData(["item", 7], { id: 7, v: 2 });
    vi.advanceTimersByTime(2_500);
    await flushMicrotasks();
    expect(idb.writeTxCalls).toBe(2);
    expect(idb.putCalls - putsAfterInitial).toBe(1);
    expect(idb.putKeys).toEqual(['q:["item",7]']);

    // Restoring into a fresh QueryClient recovers all 64 queries with the updated value for item 7
    stopSavingSession();
    const restoredClient = new QueryClient();
    await restoreSavedSession(restoredClient);
    expect(restoredClient.getQueryData(["item", 0])).toEqual({ id: 0, v: 1 });
    expect(restoredClient.getQueryData(["item", 7])).toEqual({ id: 7, v: 2 });
    expect(restoredClient.getQueryData(["item", 63])).toEqual({ id: 63, v: 1 });
  });

  it("flushes by MAX_SAVE_WAIT_MS even under continuous live updates", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    // Emit an update every 1,000ms (faster than the 2,500ms debounce) for 11 seconds
    for (let i = 1; i <= 11; i++) {
      client.setQueryData(["item", 1], { v: i });
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(idb.putCalls).toBeGreaterThanOrEqual(1);
  });

  it("recovers dirty state after a failed write and serializes overlapping writes without overtaking", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    // First write fails: nothing should be committed and dirty state must be restored.
    idb.failNextWrite = true;
    client.setQueryData(["item", 1], { v: 1 });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    expect(idb.store.size).toBe(0);

    // Next flush retries the unsaved query and succeeds even though ["item", 1] did not change again.
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    expect(idb.store.has('q:["item",1]')).toBe(true);

    // Overlapping writes must serialize so an earlier write cannot overtake a later one.
    idb.holdWriteCompletion = true;
    client.setQueryData(["item", 1], { v: 2 });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    expect(idb.pendingCompletions.length).toBe(1);

    client.setQueryData(["item", 1], { v: 3 });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    // Second write waits until first write completes.
    expect(idb.pendingCompletions.length).toBe(1);

    // Complete first write -> second write immediately starts with v: 3.
    idb.pendingCompletions.shift()!();
    await flushMicrotasks();
    expect(idb.pendingCompletions.length).toBe(1);
    idb.pendingCompletions.shift()!();
    await flushMicrotasks();

    stopSavingSession();
    const restored = new QueryClient();
    await restoreSavedSession(restored);
    expect(restored.getQueryData(["item", 1])).toEqual({ v: 3 });
  });

  it("does not erase the saved copy when an offline session drops restored queries via gcTime", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client1 = new QueryClient();
    client1.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client1);
    client1.setQueryData(["item", 1], { v: "saved-offline" });
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.store.has('q:["item",1]')).toBe(true);
    stopSavingSession();

    // New offline session restores the saved query, then drops it (simulating gcTime expiry) with no successful reads.
    const txBeforeOffline = idb.writeTxCalls;
    const client2 = new QueryClient();
    await restoreSavedSession(client2);
    expect(client2.getQueryData(["item", 1])).toEqual({ v: "saved-offline" });

    client2.removeQueries({ queryKey: ["item", 1] });
    vi.advanceTimersByTime(15_000);
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();

    // No write occurred and the saved copy remains intact for the next launch.
    expect(idb.writeTxCalls).toBe(txBeforeOffline);
    expect(idb.store.has('q:["item",1]')).toBe(true);
  });

  it("clears stale records from previous builds or legacy format on the first write of a fresh session", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    // Pre-populate store with stale records from an older build and legacy "last" key.
    idb.store.set("meta", { build: "old-build-url", queryHashes: ['["stale",1]'] });
    idb.store.set('q:["stale",1]', { queryHash: '["stale",1]', queryKey: ["stale", 1], state: { data: { old: true } } });
    idb.store.set("last", { build: "old-build-url", queries: { queries: [], mutations: [] }, navigation: null });

    const { restoreSavedSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    client.setQueryData(["item", 1], { v: "fresh" });
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(idb.clearCalls).toBe(1);
    expect(idb.store.has('q:["stale",1]')).toBe(false);
    expect(idb.store.has("last")).toBe(false);
    expect(idb.store.has('q:["item",1]')).toBe(true);
  });

  it("ignores records tagged with another build and blocks a stale build from overwriting a newer build's store", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client1 = new QueryClient();
    client1.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client1);

    // Initial write establishes meta for the current build.
    client1.setQueryData(["item", 1], { v: "build-A" });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    const buildA = (idb.store.get("meta") as { build: string }).build;
    expect(buildA).toBeTruthy();

    // Simulate another window upgrading to build-B and clearing the store.
    idb.store.clear();
    idb.store.set("meta", { build: "build-B", queryHashes: ['["item",1]'] });
    idb.store.set('q:["item",1]', {
      build: "build-B",
      query: { queryHash: '["item",1]', queryKey: ["item", 1], state: { data: { v: "build-B" }, dataUpdatedAt: 999 } },
    });

    // Window running build-A tries to do an incremental write for ["item", 1]: it must not overwrite build-B's record.
    client1.setQueryData(["item", 1], { v: "stale-build-A" });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    expect((idb.store.get('q:["item",1]') as { build: string; query: { state: { data: unknown } } }).build).toBe("build-B");
    expect((idb.store.get('q:["item",1]') as { query: { state: { data: unknown } } }).query.state.data).toEqual({ v: "build-B" });

    // Even if a mismatched-build query record sits under current build's meta, readSaved ignores it.
    stopSavingSession();
    idb.store.set("meta", { build: buildA, queryHashes: ['["item",1]', '["item",2]'] });
    idb.store.set('q:["item",1]', {
      build: buildA,
      query: { queryHash: '["item",1]', queryKey: ["item", 1], state: { data: { v: "good" }, dataUpdatedAt: 100 } },
    });
    idb.store.set('q:["item",2]', {
      build: "other-build",
      query: { queryHash: '["item",2]', queryKey: ["item", 2], state: { data: { v: "wrong-build" }, dataUpdatedAt: 100 } },
    });
    const restored = new QueryClient();
    await restoreSavedSession(restored);
    expect(restored.getQueryData(["item", 1])).toEqual({ v: "good" });
    expect(restored.getQueryData(["item", 2])).toBeUndefined();
  });

  it("merges meta.queryHashes inside the write transaction when two windows of the same build save different queries", async () => {
    const idb = installFakeIndexedDb();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: () => void) => { cb(); return 1; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const { restoreSavedSession, stopSavingSession } = await import("../src/lib/savedSession");
    const client = new QueryClient();
    client.setQueryDefaults(["item"], { meta: { resourceBody: true } });
    await restoreSavedSession(client);

    // Window 1 saves ["item", 1].
    client.setQueryData(["item", 1], { v: 1 });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    const build = (idb.store.get("meta") as { build: string }).build;

    // Simulate Window 2 (same build) writing ["item", 2] and updating meta.
    idb.store.set('q:["item",2]', {
      build,
      query: { queryHash: '["item",2]', queryKey: ["item", 2], state: { data: { v: 2 }, dataUpdatedAt: 200 } },
    });
    idb.store.set("meta", { build, queryHashes: ['["item",1]', '["item",2]'] });

    // Window 1 now saves ["item", 3]: reading meta inside its write transaction must preserve ["item", 2].
    client.setQueryData(["item", 3], { v: 3 });
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();

    const meta = idb.store.get("meta") as { build: string; queryHashes: string[] };
    expect(meta.queryHashes).toEqual(expect.arrayContaining(['["item",1]', '["item",2]', '["item",3]']));

    stopSavingSession();
    const restored = new QueryClient();
    await restoreSavedSession(restored);
    expect(restored.getQueryData(["item", 1])).toEqual({ v: 1 });
    expect(restored.getQueryData(["item", 2])).toEqual({ v: 2 });
    expect(restored.getQueryData(["item", 3])).toEqual({ v: 3 });
  });
});
