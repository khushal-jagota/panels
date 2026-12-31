/* The first import of the page. A later version of these screens saves under `regularstaff` and not
 * under `panels`. When a home goes back to this version, what the person wrote there comes back too. */
const LATER = "regularstaff";
const HERE = "panels";
/** The databases of unsent work. The others hold only copies of what the home has. */
const DATABASES = ["-web-outbox", "-update-handoff", "-update-restart"];

const nameHere = (name: string) => name.replace(new RegExp(`^${LATER}(?=[.:])`), HERE);

/** Two entries hold the names of others. */
function textHere(name: string, text: string): string {
  try {
    if (name === HERE + ".restart-fields") return JSON.stringify((JSON.parse(text) as string[]).map(nameHere));
    if (name.startsWith(HERE + ".move:"))
      return JSON.stringify((JSON.parse(text) as [string, string][]).map(([key, value]) => [nameHere(key), value]));
  } catch { /* Its reader sets an entry aside that nobody can read. */ }
  return text;
}

/** An entry that this version wrote stays, and the other one waits for the later version. */
export function bringEntriesBack(storage: Storage): void {
  for (const later of Array.from({ length: storage.length }, (_, index) => storage.key(index)!)) {
    const name = nameHere(later);
    if (name === later || storage.getItem(name) !== null) continue;
    storage.setItem(name, textHere(name, storage.getItem(later)!));
    storage.removeItem(later);
  }
}

function opened(name: string, create?: (database: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => create?.(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
async function bringDatabaseBack(end: string): Promise<void> {
  const later = await opened(LATER + end);
  const stores: { name: string; keyPath: string | string[] | null; keys: IDBRequest<IDBValidKey[]>; values: IDBRequest<unknown[]> }[] = [];
  try {
    if (later.objectStoreNames.length) {
      const reading = later.transaction([...later.objectStoreNames]);
      for (const name of later.objectStoreNames) {
        const store = reading.objectStore(name);
        stores.push({ name, keyPath: store.keyPath, keys: store.getAllKeys(), values: store.getAll() });
      }
      await finished(reading);
      const here = await opened(HERE + end, (database) => {
        for (const { name, keyPath } of stores) database.createObjectStore(name, { keyPath });
      });
      try {
        const writing = here.transaction(stores.map(({ name }) => name), "readwrite");
        for (const { name, keyPath, keys, values } of stores) keys.result.forEach((key, index) => {
          const store = writing.objectStore(name);
          const known = store.getKey(key);
          known.onsuccess = () => { if (known.result === undefined) store.put(values.result[index], keyPath === null ? key : undefined); };
        });
        await finished(writing);
      } finally { here.close(); }
      // Sent work must not come back a second time, also if the browser cannot delete it yet.
      const emptying = later.transaction(stores.map(({ name }) => name), "readwrite");
      for (const { name } of stores) emptying.objectStore(name).clear();
      await finished(emptying);
    }
  } finally { later.close(); }
  // Another tab can hold it open. The browser deletes it when that tab closes.
  indexedDB.deleteDatabase(LATER + end);
}

let back: Promise<void> | undefined;
/** Wait for this before the first read of unsent work. A failed copy stays for the next start. */
export function databasesBack(): Promise<void> {
  return (back ??= (async () => {
    const found = await indexedDB.databases?.().catch(() => []) ?? [];
    for (const end of DATABASES)
      if (found.some(({ name }) => name === LATER + end)) await bringDatabaseBack(end).catch(() => undefined);
  })());
}

for (const kind of ["localStorage", "sessionStorage"] as const)
  try { bringEntriesBack(window[kind]); } catch { /* A browser can refuse storage. */ }
