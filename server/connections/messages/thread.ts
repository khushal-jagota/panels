import type { ReadQuery, PeoplePage } from './people.ts';
import { Worker } from 'node:worker_threads';
import type { Device, OpenDevice, StoreLocation } from './index.ts';
import type { Entry, History } from './history.ts';

export interface Start {
  saved: string | null;
  store: StoreLocation;
}
export type Request =
  | { kind: 'send'; args: Parameters<Device['send']> }
  | { kind: 'lookupPhone'; lid: string }
  | { kind: 'people'; query: ReadQuery }
  | { kind: 'search'; args: Parameters<History['read']> }
  | { kind: 'older' | 'download'; item: Entry }
  | { kind: 'close'; unlink: boolean };
export type Response =
  | { kind: 'qr'; code: string }
  | { kind: 'account'; number: string | null }
  | { kind: 'lost' | 'fault' }
  | { kind: 'answer'; id: number; result?: unknown };

// The socket, its keys, imports and searches share a thread. Only one page crosses to the home.
export const open_whatsapp: OpenDevice = async (saved, events, store) => {
  let worker: Worker | undefined;
  let account: string | null = null;
  let closing = false;
  let sequence = 0;
  let failures = 0;
  let retry: NodeJS.Timeout | undefined;
  let stable: NodeJS.Timeout | undefined;
  const pending = new Map<number, (value: unknown) => void>();
  function call<T>(request: Request) {
    return new Promise<T>((resolve, reject) => {
      if (!worker) return reject(Error('Device stopped'));
      const id = ++sequence;
      pending.set(id, (value) =>
        value === undefined ? reject(Error('Device unavailable')) : resolve(value as T),
      );
      worker.postMessage({ id, request });
    });
  }
  function setAccount(next: string | null) {
    if (account === next) return;
    account = next;
    if (!closing) events.availabilityChanged?.();
  }
  function stopped() {
    worker = undefined;
    setAccount(null);
    clearTimeout(stable);
    // Never replay a request. A send can have reached WhatsApp before the failure.
    for (const finish of pending.values()) finish(undefined);
    pending.clear();
    const wait = [1000, 3000, 10000][failures++];
    if (!closing && saved && wait !== undefined) retry = setTimeout(start, wait);
  }
  function start() {
    retry = undefined;
    try {
      worker = new Worker(new URL('./device_worker.ts', import.meta.url), {
        execArgv: [],
        workerData: { saved, store } satisfies Start,
      });
    } catch {
      stopped();
      return;
    }
    // An uncaught error always precedes exit. Wait for exit before reopening the same store.
    worker.once('error', () => setAccount(null));
    worker.once('exit', stopped);
    worker.on('message', (event: Response) => {
      if (closing && event.kind !== 'answer') return;
      switch (event.kind) {
        case 'qr':
          events.qr(event.code);
          break;
        case 'account':
          setAccount(event.number);
          clearTimeout(stable);
          if (account) {
            saved = 'stored';
            stable = setTimeout(() => {
              failures = 0;
            }, 60_000);
          }
          break;
        case 'fault':
          void worker?.terminate();
          break;
        case 'lost':
          closing = true;
          account = null;
          events.lost();
          break;
        case 'answer':
          pending.get(event.id)?.(event.result);
          pending.delete(event.id);
          break;
      }
    });
  }
  start();
  return {
    account: () => account,
    check() {
      if (closing || worker || retry || !saved) return;
      failures = 0;
      start();
    },
    save: () => saved ?? 'stored',
    send: (...args) => call<'sent' | 'unknown' | 'changed'>({ kind: 'send', args }),
    lookupPhone: async (lid) =>
      (await call<string | null>({ kind: 'lookupPhone', lid })) ?? undefined,
    people: (query) => call<PeoplePage>({ kind: 'people', query }),
    search: (...args) => call<ReturnType<History['read']>>({ kind: 'search', args }),
    older: (item) => call<string>({ kind: 'older', item }),
    download: async (item) => Buffer.from(await call<Uint8Array>({ kind: 'download', item })),
    async close(unlink) {
      closing = true;
      clearTimeout(retry);
      clearTimeout(stable);
      if (!worker) return false;
      try {
        return await call<boolean>({ kind: 'close', unlink });
      } finally {
        await worker?.terminate();
      }
    },
  };
};
