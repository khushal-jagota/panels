import { vi } from "vitest";

/** The databases opened before this count went up are closed. */
let closings = 0;
let readOnly = false;
export function refuseWrites(): () => void {
  readOnly = true;
  return () => { readOnly = false; };
}
let fileRefusal: Error | undefined;
/** A temporary WebKit session aborts a write that holds a File or Blob. */
export function refuseFiles(name = "UnknownError"): () => void {
  fileRefusal = Object.assign(new Error("File refused"), { name });
  return () => { fileRefusal = undefined; };
}
/** The browser closes every open database, as it can at any time. */
export function closeDatabases(): void { closings++; }

export function tabStorage(keepWindow = false): Map<string, string> {
  const store = new Map<string, string>();
  const events = new EventTarget();
  if (!keepWindow) vi.stubGlobal("window", {addEventListener: events.addEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events), sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
    get length() {return store.size;}, key: (index: number) => [...store.keys()][index] ?? null}});
  vi.stubGlobal("sessionStorage", window.sessionStorage);
  const rows = new Map<string, unknown>();
  const locks = new Map<string, Promise<unknown>>();
  const manager = {async request(key: string, options: {ifAvailable: boolean}, action: (lock: unknown) => Promise<unknown>) {
    if (options.ifAvailable && locks.has(key)) return action(null);
    const task = (locks.get(key) ?? Promise.resolve()).then(() => action({name:key}));
    locks.set(key, task);
    try { return await task; } finally { if (locks.get(key) === task) locks.delete(key); }
  }};
  if (typeof navigator === "undefined") vi.stubGlobal("navigator", {locks: manager});
  else Object.defineProperty(navigator, "locks", {value: manager, configurable: true});
  vi.stubGlobal("IDBKeyRange", {bound: (lower:string,upper:string) => ({lower,upper})});
  const match = (key?: {lower:string;upper:string}) => [...rows.keys()].filter(id => !key || (id >= key.lower && id <= key.upper)).sort();
  vi.stubGlobal("indexedDB", {open: () => {
    const request: any = {};
    const opened = closings;
    queueMicrotask(() => {
      request.result = {close() {}, transaction(_name: string, mode: string) {
        if (mode === "readwrite" && readOnly) throw new Error("Write refused");
        if (opened !== closings) throw new Error("The database connection is closing.");
        let requests = 0;
        const complete = () => { if (transaction.error) transaction.onabort?.(); else if (!requests) transaction.oncomplete?.(); };
        const answered = (result: unknown) => {
          const answer: any = {result};
          requests++;
          queueMicrotask(() => { answer.onsuccess?.(); requests--; });
          return answer;
        };
        const transaction: any = {objectStore: () => ({
          add(value: any, key: string) {rows.set(key, structuredClone(value)); return answered(key);},
          put(value: any, key = value.key) {
            if (fileRefusal && value?.attachment?.file instanceof Blob) {
              const refusal = fileRefusal;
              // The request fails first. The transaction has its error only when it aborts.
              requests++;
              queueMicrotask(() => { transaction.onerror?.({ target: { error: refusal } }); transaction.error = refusal; requests--; });
              return {};
            }
            rows.set(key, structuredClone(value)); return answered(key);},
          get(key: any) {return answered(structuredClone(rows.get(typeof key === "string" ? key : match(key)[0]!)));},
          getAll(key?: any) {return answered(match(key).map(id => structuredClone(rows.get(id))));},
          getAllKeys(key?: any) {return answered(match(key));},
          delete(key: string) {rows.delete(key); return answered(undefined);}
        })};
        queueMicrotask(function finish() { if (requests) queueMicrotask(finish); else complete(); });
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
