/** A claim lasts through the saved answer. Closing the page releases it even on plain HTTP. */
export async function exclusive<T>(key: string, work: () => Promise<T>, wait = true): Promise<T | undefined> {
  const name = "panels-outbox:" + key;
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(name, { ifAvailable: !wait }, lock => lock ? work() : undefined);

  // HTTP has no Web Locks. Only the creator of the empty database owns it. A delete
  // waits for that connection to close. No timer can take a claim from a slow tab.
  for (;;) {
    let created = false;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => { created = true; };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (created) {
      try { return await work(); }
      finally { db.close(); indexedDB.deleteDatabase(name); }
    }
    db.close();
    const available = await new Promise<boolean>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onblocked = () => { if (!wait) resolve(false); };
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
    if (!available) return;
  }
}

/** Hold an exclusive resource until its page or transfer releases it. */
export function claim(key: string, wait = true): Promise<(() => void) | undefined> {
  return new Promise((resolve, reject) => {
    void exclusive(key, () => new Promise<void>(release => resolve(release)), wait)
      .then(() => resolve(undefined), reject);
  });
}
