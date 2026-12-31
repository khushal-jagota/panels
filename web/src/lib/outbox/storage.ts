import { isRemovedHere } from "../deviceRemoval";
import { databasesBack } from "../savedEntries";

let database: Promise<IDBDatabase> | undefined;
let factory: IDBFactory;
let home = "";
let opening: Promise<void> | undefined;
let restoreHome: (() => Promise<void>) | undefined;
let begin: (scope: string) => void;

export function startMessageStorage(restore: () => Promise<void>): void {
  restoreHome = restore;
  opening = new Promise<string>(resolve => { begin = resolve; }).then(async scope => {
    home = scope;
    await restore();
  });
  void opening.catch(() => { opening = undefined; });
}

export function selectMessageHome(scope: string): void { begin?.(scope); }
export function waitingForMessageHome(): boolean { return !!restoreHome && !home; }
export function messagesReady(): Promise<void> {
  if (!restoreHome) return Promise.resolve();
  if (!opening) {
    opening = restoreHome();
    void opening.catch(() => { opening = undefined; });
  }
  return opening;
}
export function nameOf(kind: string, key = ""): string {
  return encodeURIComponent(home) + ":" + kind + ":" + key;
}

function open(): Promise<IDBDatabase> {
  if (isRemovedHere()) throw new Error("This browser was removed.");
  if (database && factory === indexedDB) return database;
  factory = indexedDB;
  database = databasesBack().then(() => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("panels-web-outbox", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("items");
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      db.onclose = () => { database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }));
  database.catch(() => { database = undefined; });
  return database;
}

export async function items<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try { tx = db.transaction("items", mode); }
    catch (error) { database = undefined; reject(error); return; }
    // The transaction has its error only when it aborts, not at the error event before that.
    tx.onabort = () => reject(tx.error);
    try {
      const result = work(tx.objectStore("items"));
      tx.oncomplete = () => resolve(result());
    } catch (error) { tx.abort(); reject(error); }
  });
}

export function read<T>(key: string): Promise<T | undefined> {
  return items("readonly", store => {
    const request = store.get(key);
    return () => request.result;
  });
}

export function put(key: string, value: unknown): Promise<void> {
  return items("readwrite", store => {
    if (value === undefined) store.delete(key);
    else store.put(value, key);
    return () => undefined;
  });
}

export function range(prefix: string): IDBKeyRange {
  return IDBKeyRange.bound(prefix, prefix + "\uffff");
}

export function list<T>(prefix: string): Promise<T[]> {
  return items("readonly", store => {
    const request = store.getAll(range(prefix));
    return () => request.result;
  });
}

/** A restored tab can bring a source back after its message or edit has gone. */
export function moveOnce(key: string, source: string, value: unknown, files: [string, unknown][] = []): Promise<void> {
  return items("readwrite", store => {
    const mark = nameOf("moved", source);
    const moved = store.get(mark);
    moved.onsuccess = () => {
      if (moved.result) return;
      const previous = store.get(key);
      previous.onsuccess = () => {
        if (!previous.result) {
          store.put(value, key);
          for (const [fileKey, file] of files) store.put(file, fileKey);
        }
        store.put(true, mark);
      };
    };
    return () => undefined;
  });
}
