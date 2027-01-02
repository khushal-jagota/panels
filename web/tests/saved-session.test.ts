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
      transaction: vi.fn((_name: string, _mode?: string) => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          error: unknown;
          objectStore: () => {
            get: (key: string) => {
              result?: unknown;
              error?: unknown;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            };
            put: (value: unknown, key: string) => void;
          };
        } = {
          oncomplete: null,
          onerror: null,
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
              store.set(key, value);
              queueMicrotask(() => tx.oncomplete?.());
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
    get openCalls() { return openCalls; },
    get putCalls() { return putCalls; },
  };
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
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.putCalls).toBe(1);
    expect(idb.openCalls).toBe(1);
    expect(idb.dbs[0].closed).toBe(false);

    // onversionchange closes the cached DB; next write opens a fresh one
    idb.dbs[0].onversionchange?.(new Event("versionchange"));
    expect(idb.dbs[0].closed).toBe(true);

    client.setQueryData(["item", 1], { v: 4 });
    vi.advanceTimersByTime(2_500);
    idleCallback!();
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.openCalls).toBe(2);
    expect(idb.putCalls).toBe(2);

    // stopSavingSession closes the cached DB and cancels pending work
    client.setQueryData(["item", 1], { v: 5 });
    stopSavingSession();
    expect(idb.dbs[1].closed).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(idb.putCalls).toBe(2);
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
    expect(idb.putCalls).toBe(0);

    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.putCalls).toBe(1);

    // Second pagehide with no new changes should not write again
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.putCalls).toBe(1);

    // visibilitychange to hidden flushes dirty state
    client.setQueryData(["item", 1], { v: 3 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.putCalls).toBe(2);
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
});
