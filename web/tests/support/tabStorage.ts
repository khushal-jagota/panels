import { vi } from "vitest";
import { resetSentMessageBytesForTest } from "../../src/lib/conversation/sentMessages/store";

export function tabStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
    get length() {return store.size;}, key: (index: number) => [...store.keys()][index] ?? null}});
  vi.stubGlobal("sessionStorage", window.sessionStorage);
  const rows = new Map<string, unknown>();
  vi.stubGlobal("indexedDB", {open: () => {
    const request: any = {};
    queueMicrotask(() => {
      request.result = {close() {}, transaction() {
        const transaction: any = {objectStore: () => ({
          put(value: any) {rows.set(value.key, structuredClone(value)); return {result: value.key};},
          getAll() {return {result: [...rows.values()]};},
          delete(key: string) {rows.delete(key); return {result: undefined};}
        })};
        queueMicrotask(() => transaction.oncomplete());
        return transaction;
      }};
      request.onsuccess();
    });
    return request;
  }});
  resetSentMessageBytesForTest();
  return store;
}
