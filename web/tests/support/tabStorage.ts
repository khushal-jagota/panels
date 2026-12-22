import { vi } from "vitest";

/** The databases opened before this count went up are closed. */
let closings = 0;
/** The browser closes every open database, as it can at any time. */
export function closeDatabases(): void { closings++; }

export function tabStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
    get length() {return store.size;}, key: (index: number) => [...store.keys()][index] ?? null}});
  vi.stubGlobal("sessionStorage", window.sessionStorage);
  const rows = new Map<string, unknown>();
  vi.stubGlobal("indexedDB", {open: () => {
    const request: any = {};
    const opened = closings;
    queueMicrotask(() => {
      request.result = {close() {}, transaction() {
        if (opened !== closings) throw new Error("The database connection is closing.");
        const answered = (result: unknown) => {
          const answer: any = {result};
          queueMicrotask(() => answer.onsuccess?.());
          return answer;
        };
        const transaction: any = {objectStore: () => ({
          put(value: any, key = value.key) {rows.set(key, structuredClone(value)); return answered(key);},
          get(key: string) {return answered(rows.get(key));},
          getAll() {return answered([...rows.values()]);},
          delete(key: string) {rows.delete(key); return answered(undefined);}
        })};
        queueMicrotask(() => transaction.oncomplete());
        return transaction;
      }};
      request.onsuccess();
    });
    return request;
  }});
  return store;
}

/** The browser refuses to open a database until the returned function is called. */
export function refuseDatabase(): () => void {
  const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
    const request: any = {error: new Error("refused")};
    // A task, not a microtask: code that opens without end then fails a test, and does not hang it.
    setTimeout(() => request.onerror());
    return request;
  });
  return () => open.mockRestore();
}
