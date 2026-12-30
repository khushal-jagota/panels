import { parentPort, workerData } from 'node:worker_threads';
import { History } from './history.ts';
import type { Device } from './index.ts';
import type { Request, Response, Start } from './thread.ts';
import { connect_whatsapp } from './whatsapp.ts';

const { saved, store } = workerData as Start;
const history = new History(store.directory, store.id, store.key);
const post = (event: Response) => parentPort!.postMessage(event);
let device: Device;
let timer: NodeJS.Timeout | undefined;
let account: string | null = null;
function persist() {
  clearTimeout(timer);
  timer = undefined;
  history.remember(device.save());
}
function changed() {
  if (!device) return;
  const number = device.account();
  if (number !== account) {
    persist();
    account = number;
    post({ kind: 'account', number });
  } else timer ??= setTimeout(persist, 250);
}
const previous = history.restore() ?? saved;
if (previous === 'stored') throw Error('Missing device keys');
device = await connect_whatsapp(previous, {
  qr: (code) => post({ kind: 'qr', code }),
  changed,
  lost: () => post({ kind: 'lost' }),
  save: (batch) => history.save(batch),
  clear: (chat, id) => history.clear(chat, id),
});
persist();
post({ kind: 'ready' });
const requested = new Map<string, { id: string; time: number; state: string }>();
function earlier(item: import('./history.ts').Entry) {
  const { chat, message } = item;
  const prior = requested.get(chat);
  if (prior?.id === message && Date.now() - prior.time < 180000) return prior.state;
  const attempt = { id: message, time: Date.now(), state: 'waiting for the phone' };
  requested.set(chat, attempt);
  const fetch = (alternate: boolean) => device.older!(item, alternate).catch(() => 'unavailable');
  void fetch(false);
  setTimeout(() => {
    if (history.oldest(chat)?.message !== message) return;
    void fetch(true);
    setTimeout(() => {
      if (history.oldest(chat)?.message === message)
        attempt.state = 'No older messages arrived. Check that the phone is online.';
    }, 60000).unref();
  }, 60000).unref();
  return 'Older messages requested. Read the chat again to see what arrived.';
}
async function act(request: Request) {
  switch (request.kind) {
    case 'close':
      try {
        return await device.close(request.unlink);
      } finally {
        persist();
        history.close(false, () => {});
      }
    case 'send': {
      const content = request.args[3];
      if (content.file) content.file.bytes = Buffer.from(content.file.bytes);
      return device.send(...request.args);
    }
    case 'download':
      return device.download!(request.item);
    case 'older':
      return earlier(request.item);
  }
}
parentPort!.on('message', async ({ id, request }: { id: number; request: Request }) => {
  try {
    post({ kind: 'answer', id, result: await act(request) });
  } catch {
    post({ kind: 'answer', id });
  }
});
