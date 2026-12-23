const modules = new Map<string, Promise<unknown>>();
const settledModules = new Set<string>();

export function cachedImport<T>(key: string, load: () => Promise<T>): Promise<T> {
  let module = modules.get(key) as Promise<T> | undefined;
  if (!module) {
    module = load();
    modules.set(key, module);
    void module.then(() => settledModules.add(key), () => modules.delete(key));
  }
  return module;
}

export function importSettled(key: string): boolean {
  return settledModules.has(key);
}
