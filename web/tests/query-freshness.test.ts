import { QueryObserver } from "@tanstack/svelte-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reconcileResources, startChangeStream, stopChangeStream } from "../src/lib/changeStream";
import { queryClient } from "../src/lib/queryClient";
import { FakeWebSocket, stubPage, stubPageDocument } from "./support/fakeLiveSocket";

function stubWindowEvents() {
  const events = new EventTarget();
  vi.stubGlobal("addEventListener", (name: string, listener: () => void) => events.addEventListener(name, listener));
  vi.stubGlobal("removeEventListener", (name: string, listener: () => void) => events.removeEventListener(name, listener));
  return events;
}

function setupLiveEnvironment() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  vi.stubGlobal("window", globalThis);
  stubWindowEvents();
  stubPage();
  vi.stubGlobal("document", stubPageDocument());
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
}

async function connectChangeStream(): Promise<FakeWebSocket> {
  startChangeStream();
  await vi.advanceTimersByTimeAsync(0);
  const socket = FakeWebSocket.current;
  socket.ready();
  await vi.advanceTimersByTimeAsync(0);
  return socket;
}

async function mountAndWait<T>(options: {
  queryKey: readonly unknown[];
  queryFn: () => Promise<T>;
  meta?: Record<string, unknown>;
  retry?: boolean | number;
}): Promise<() => void> {
  const observer = new QueryObserver(queryClient, options);
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  return unsubscribe;
}

afterEach(() => {
  if (typeof document !== "undefined") stopChangeStream();
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live change stream query freshness gate", () => {
  it("skips redundant remount refetches when the live stream stays connected with no changes", async () => {
    setupLiveEnvironment();
    await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t1"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(100);
    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t1"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountSecond();
  });

  it("refetches on remount when the live stream is not connected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({ queryKey: ["offline-ticket"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(100);
    const unmountSecond = await mountAndWait({ queryKey: ["offline-ticket"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("refetches on remount after a change ping arrives while unmounted", async () => {
    setupLiveEnvironment();
    const socket = await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    let version = 1;
    const queryFn = vi.fn(async () => ({ version }));
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t2"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    version = 2;
    await vi.advanceTimersByTimeAsync(10);
    socket.change();

    // Even before the debounce timer fires, remounting must refetch.
    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t2"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(["ticket", "t2"])).toEqual({ version: 2 });
    unmountSecond();
  });

  it("refetches on remount if a change ping arrived while a resource fetch was in flight", async () => {
    setupLiveEnvironment();
    const socket = await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    let resolveFirst!: (value: { body: { v: number }; epoch: null; revision: null; decodedBytes: number; readStartedAt: number }) => void;
    let call = 0;
    const queryFn = vi.fn(() => {
      call += 1;
      const readStartedAt = Date.now();
      if (call === 1) {
        return new Promise<{ body: { v: number }; epoch: null; revision: null; decodedBytes: number; readStartedAt: number }>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ body: { v: 2 }, epoch: null, revision: null, decodedBytes: 0, readStartedAt });
    });

    const observer = new QueryObserver(queryClient, { queryKey: ["ticket", "in-flight"], queryFn });
    const unmountFirst = observer.subscribe(() => {});
    const readStartedAt = Date.now();
    await vi.advanceTimersByTimeAsync(10);
    socket.change();
    await vi.advanceTimersByTimeAsync(10);
    resolveFirst({ body: { v: 1 }, epoch: null, revision: null, decodedBytes: 0, readStartedAt });
    await vi.advanceTimersByTimeAsync(0);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(10);
    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "in-flight"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("refetches on remount after a disconnect and reconnect", async () => {
    setupLiveEnvironment();
    const socket = await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t3"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(10);
    socket.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    FakeWebSocket.current.ready();
    await vi.advanceTimersByTimeAsync(10);

    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t3"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("refetches on remount after invalidateQueries marks an inactive query invalidated", async () => {
    setupLiveEnvironment();
    await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t4"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await queryClient.invalidateQueries({ queryKey: ["ticket", "t4"] });
    await vi.advanceTimersByTimeAsync(10);

    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t4"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("refetches on remount after reconcileResources is triggered by a local write", async () => {
    setupLiveEnvironment();
    await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t5"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(10);
    await reconcileResources();
    await vi.advanceTimersByTimeAsync(10);

    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t5"], queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("always refetches queries with followsChangeStream: false", async () => {
    setupLiveEnvironment();
    await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    const queryFn = vi.fn(async () => ({ value: 1 }));
    const unmountFirst = await mountAndWait({
      queryKey: ["ticket", "t6", "code"],
      queryFn,
      meta: { followsChangeStream: false }
    });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    await vi.advanceTimersByTimeAsync(100);
    const unmountSecond = await mountAndWait({
      queryKey: ["ticket", "t6", "code"],
      queryFn,
      meta: { followsChangeStream: false }
    });
    expect(queryFn).toHaveBeenCalledTimes(2);
    unmountSecond();
  });

  it("refetches on remount when the previous fetch ended in an error state", async () => {
    setupLiveEnvironment();
    await connectChangeStream();
    await vi.advanceTimersByTimeAsync(10);

    let fail = true;
    const queryFn = vi.fn(async () => {
      if (fail) throw new Error("temporary failure");
      return { value: 1 };
    });
    const unmountFirst = await mountAndWait({ queryKey: ["ticket", "t7"], queryFn, retry: false });
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmountFirst();

    fail = false;
    await vi.advanceTimersByTimeAsync(100);
    const unmountSecond = await mountAndWait({ queryKey: ["ticket", "t7"], queryFn, retry: false });
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(["ticket", "t7"])).toEqual({ value: 1 });
    unmountSecond();
  });
});
