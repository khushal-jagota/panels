import { get } from "svelte/store";
import { connectionStatus, probeServer, retryLiveSocket } from "./liveSocket";
import { connectionReturned } from "./repeatedReads";

/** A server that is away sends this part of the app when it is back. */
async function loadThroughOutage<T>(load: () => Promise<T>): Promise<T> {
  try { return await load(); } catch (error) {
    const status = get(connectionStatus);
    if (status === "connecting" || (status === "connected" && await probeServer())) throw error;
    const back = connectionReturned();
    // The socket can miss for a while that the server is away.
    if (get(connectionStatus) === "connected") retryLiveSocket();
    await back;
    return load();
  }
}

const modules = new Map<string, Promise<unknown>>();
const settledModules = new Set<string>();

export function cachedImport<T>(key: string, load: () => Promise<T>): Promise<T> {
  let module = modules.get(key) as Promise<T> | undefined;
  if (!module) {
    module = loadThroughOutage(load);
    modules.set(key, module);
    void module.then(() => settledModules.add(key), () => modules.delete(key));
  }
  return module;
}

export function importSettled(key: string): boolean {
  return settledModules.has(key);
}
