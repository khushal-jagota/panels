import { peopleRead } from './people.ts';
import { parentPort, workerData } from 'node:worker_threads';
import { OlderMessages } from './older.ts';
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
const older = new OlderMessages(
  (chat) => history.oldest(chat),
  (item, alternate) => device.older!(item, alternate),
);
const previous = history.restore() ?? saved;
if (previous === 'stored') throw Error('Missing device keys');
device = await connect_whatsapp(previous, {
  qr: (code) => post({ kind: 'qr', code }),
  changed,
  fault: () => post({ kind: 'fault' }),
  lost: () => {
    older.close();
    post({ kind: 'lost' });
  },
  phoneAvailable: () => older.available(),
  save: (batch) => history.save(batch),
  clear: (chat, id) => history.clear(chat, id),
});
persist();
async function act(request: Request) {
  switch (request.kind) {
    case 'close':
      older.close();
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
    case 'lookupPhone':
      return (await device.lookupPhone?.(request.lid)) ?? null;
    case 'people':
      return peopleRead(history, request.query, device.lookupPhone);
    case 'search':
      return history.read(...request.args);
    case 'download':
      return device.download!(request.item);
    case 'older':
      return older.request(request.item);
  }
}
parentPort!.on('message', async ({ id, request }: { id: number; request: Request }) => {
  try {
    post({ kind: 'answer', id, result: await act(request) });
  } catch {
    post({ kind: 'answer', id });
  }
});
