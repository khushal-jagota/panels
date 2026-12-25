import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import type { TelegramMessage, TelegramUpdate } from '../contracts.ts';

/** What the next call of a method gets in place of its answer. */
export type TelegramFault =
  | { status: number }
  | { too_many_for_seconds: number }
  /** The connection breaks, before or after Telegram did the work. */
  | 'cut_before'
  | 'cut_after';
export const STAND_IN_TOKEN = '4242:invented_key';
export const STAND_IN_ACCOUNT = 7001;

/** A stand-in for Telegram on this machine, with invented data. Give its `address` to the Telegram part. */
export async function start_telegram_stand_in() {
  const telegram = {
    address: '',
    token: STAND_IN_TOKEN,
    calls: [] as string[],
    /** Another program used this bot before. */
    webhook: true,
    /** What the home did not confirm. */
    waiting: [] as TelegramUpdate[],
    /** The texts that the bot posted, with the chat of each. */
    posts: [] as { chat_id: number; text: string; formatted: boolean }[],
    eyes: [] as number[],
    fail_next(method: string, ...faults: TelegramFault[]) {
      failures.set(method, [...(failures.get(method) ?? []), ...faults]);
    },
    /** By default a message of the User in the private chat. */
    write(text: string | undefined, marks: Partial<TelegramMessage> = {}): TelegramMessage {
      const from = marks.from ?? { id: STAND_IN_ACCOUNT };
      const message: TelegramMessage = {
        message_id: ++count,
        date: Math.floor(Date.now() / 1000),
        chat: { id: from.id, type: 'private' },
        from,
        text,
        ...marks,
      };
      telegram.waiting.push({ update_id: 500 + count, message });
      return message;
    },
    /** The User opens the link of Settings and presses Start. */
    press_start(open_telegram: string, marks: Partial<TelegramMessage> = {}) {
      return telegram.write(`/start ${new URL(open_telegram).searchParams.get('start')}`, marks);
    },
    posted: () => telegram.posts.map(({ text }) => text),
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  const failures = new Map<string, TelegramFault[]>();
  let count = 0;

  const post = (chat_id: number, text: string, formatted: boolean) => {
    telegram.posts.push({ chat_id, text, formatted });
    return { message_id: ++count };
  };
  const methods: Record<string, (input: any) => unknown> = {
    getMe: () => ({ id: Number(telegram.token.split(':')[0]), username: 'example_boss_bot' }),
    deleteWebhook() {
      telegram.webhook = false;
      return true;
    },
    async getUpdates({ offset, timeout }) {
      telegram.waiting = telegram.waiting.filter(({ update_id }) => update_id >= offset);
      for (const end = Date.now() + timeout * 1000; Date.now() < end; await wait(5))
        if (telegram.waiting.length) break;
      return telegram.waiting;
    },
    sendMessage: ({ chat_id, text }) => post(chat_id, text, false),
    sendRichMessage: ({ chat_id, rich_message }) => post(chat_id, rich_message.markdown, true),
    setMessageReaction({ message_id, reaction }) {
      if (reaction[0].emoji === '👀') telegram.eyes.push(message_id);
      return true;
    },
  };
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const piece of request) body += piece;
    const [, bot, method = ''] = request.url!.split('/');
    const refuse = (status: number, more = {}) =>
      response.writeHead(status).end(JSON.stringify({ ok: false, error_code: status, ...more }));
    telegram.calls.push(method);
    if (bot !== `bot${telegram.token}`) return refuse(401);
    const fault = failures.get(method)?.shift();
    if (fault === 'cut_before') return request.socket.destroy();
    if (typeof fault === 'object')
      return 'status' in fault
        ? refuse(fault.status)
        : refuse(429, { parameters: { retry_after: fault.too_many_for_seconds } });
    if (!methods[method]) return refuse(404);
    if (method === 'getUpdates' && telegram.webhook) return refuse(409);
    const result = await methods[method](JSON.parse(body));
    if (fault === 'cut_after') return request.socket.destroy();
    response.end(JSON.stringify({ ok: true, result }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  telegram.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return telegram;
}
