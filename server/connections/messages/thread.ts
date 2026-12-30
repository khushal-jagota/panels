import { Worker } from 'node:worker_threads';
import type { Device, OpenDevice, StoreLocation } from './index.ts';
import type { Entry } from './history.ts';

export interface Start {
  saved: string | null;
  store: StoreLocation;
}
export type Request =
  | { kind: 'send'; args: Parameters<Device['send']> }
  | { kind: 'older' | 'download'; item: Entry }
  | { kind: 'close'; unlink: boolean };
export type Response =
  | { kind: 'ready' }
  | { kind: 'qr'; code: string }
  | { kind: 'account'; number: string | null }
  | { kind: 'lost' }
  | { kind: 'answer'; id: number; result?: unknown };

// The socket, its keys, and history imports run together. No history batches cross to the home loop.
export const open_whatsapp: OpenDevice = async (saved, events, store) => {
  const worker = new Worker(new URL('./device_worker.ts', import.meta.url), {
    execArgv: [],
    workerData: { saved, store } satisfies Start,
  });
  let account: string | null = null;
  let closing = false;
  let ended = false;
  let sequence = 0;
  const ready = Promise.withResolvers<void>();
  const pending = new Map<number, (value: unknown) => void>();
  function call<T>(request: Request) {
    return new Promise<T>((resolve, reject) => {
      if (ended) return reject(Error('Device stopped'));
      const id = ++sequence;
      pending.set(id, (value) =>
        value === undefined ? reject(Error('Device unavailable')) : resolve(value as T),
      );
      worker.postMessage({ id, request });
    });
  }
  worker.on('message', (event: Response) => {
    switch (event.kind) {
      case 'ready':
        ready.resolve();
        break;
      case 'qr':
        events.qr(event.code);
        break;
      case 'account':
        account = event.number;
        break;
      case 'lost':
        account = null;
        events.lost();
        break;
      case 'answer':
        pending.get(event.id)?.(event.result);
        pending.delete(event.id);
        break;
    }
  });
  function stop() {
    if (ended) return;
    ended = true;
    ready.reject(Error('Could not open device'));
    for (const finish of pending.values()) finish(undefined);
    pending.clear();
    if (!closing) events.lost();
  }
  worker.once('error', stop);
  worker.once('exit', stop);
  await ready.promise;
  return {
    account: () => account,
    save: () => 'stored',
    send: (...args) => call<'sent' | 'unknown' | 'changed'>({ kind: 'send', args }),
    older: (item) => call<string>({ kind: 'older', item }),
    download: async (item) => Buffer.from(await call<Uint8Array>({ kind: 'download', item })),
    async close(unlink) {
      closing = true;
      try {
        return await call<boolean>({ kind: 'close', unlink });
      } finally {
        await worker.terminate();
      }
    },
  };
};
