import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import type { TelegramMessage, TelegramUpdate } from '../contracts.ts';

class Refusal extends Error {}
const refusal = (reason: string) => new Refusal(reason);
/** What the next call of a method gets in place of its answer. */
export type TelegramFault =
  | { status: number }
  | { too_many_for_seconds: number }
  /** The connection breaks, before or after Telegram did the work. */
  | 'cut_before'
  | 'cut_after'
  /** Telegram did the work, and its answer does not come before the home stops. */
  | 'no_answer';
export const STAND_IN_TOKEN = '4242:invented_key';
export const STAND_IN_ACCOUNT = 7001;

export interface StandInPost {
  message_id: number;
  chat_id: number;
  text: string;
  formatted: boolean;
  reply_markup?: {
    inline_keyboard?: { text: string; callback_data?: string; url?: string }[][];
    force_reply?: boolean;
  };
  file?: { name: string; bytes: string; as: 'photo' | 'document' };
}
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
    posts: [] as StandInPost[],
    /** What the bot showed over the chat after a press. */
    notices: [] as string[],
    commands: [] as { command: string; description: string }[],
    /** A file that the User sends, for example as `{ document }`. */
    file(name: string, bytes: Uint8Array, marks: object = {}) {
      const file_id = `file-${++count}`;
      files.set(file_id, bytes);
      return { file_id, file_name: name, file_size: bytes.length, ...marks };
    },
    /** The User changes a message. */
    change(message: TelegramMessage, text: string) {
      const edited_message = { ...message, text, edit_date: Math.floor(Date.now() / 1000) };
      telegram.waiting.push({ update_id: 500 + ++count, edited_message });
    },
    /** Finds a post by a part of its text, newest first. */
    card(part: string): StandInPost {
      const found = telegram.posts.findLast(({ text }) => text.includes(part));
      if (!found) throw new Error(`No post with ${part}`);
      return found;
    },
    buttons: (post: StandInPost): string[] =>
      (post.reply_markup?.inline_keyboard ?? []).flat().map(({ text }) => text),
    press(post: StandInPost, label: string, account = STAND_IN_ACCOUNT) {
      const { message_id, reply_markup, text } = post;
      const key = reply_markup!.inline_keyboard!.flat().find(({ text }) => text === label)!;
      const callback_query = {
        id: `press-${++count}`,
        from: { id: account },
        data: key.callback_data,
        message: { message_id, text },
      };
      telegram.waiting.push({ update_id: 500 + count, callback_query });
    },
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
      const replied = telegram.posts.find(
        (post) => post.message_id === marks.reply_to_message?.message_id,
      );
      if (replied) {
        const from_the_bot = {
          from: { id: Number(telegram.token.split(':')[0]) },
          text: replied.text,
        };
        message.reply_to_message = { message_id: replied.message_id, ...from_the_bot };
      }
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

  const files = new Map<string, Uint8Array>();
  const post = (content: Omit<StandInPost, 'message_id'>) => {
    if (content.text.length > (content.formatted ? 32_768 : 4096)) return refusal('too long');
    const keys = content.reply_markup?.inline_keyboard?.flat() ?? [];
    if (keys.some(({ callback_data = '' }) => Buffer.byteLength(callback_data) > 64))
      return refusal('BUTTON_DATA_INVALID');
    telegram.posts.push({ ...content, message_id: ++count });
    return { message_id: count };
  };
  const edit = (message_id: number, change: Partial<StandInPost>) => {
    const found = telegram.posts.find((one) => one.message_id === message_id);
    if (!found) return refusal('message to edit not found');
    const before = JSON.stringify(found);
    Object.assign(found, change);
    if (!found.reply_markup?.inline_keyboard?.length) delete found.reply_markup;
    return JSON.stringify(found) === before
      ? refusal('Bad Request: message is not modified')
      : { message_id };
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
    sendMessage: (input) => post({ ...content_of(input), chat_id: input.chat_id }),
    sendRichMessage: (input) => post({ ...content_of(input), chat_id: input.chat_id }),
    sendPhoto: (input) => post_file(input, 'photo'),
    sendDocument: (input) => post_file(input, 'document'),
    editMessageText: (input) => edit(input.message_id, content_of(input)),
    editMessageReplyMarkup: ({ message_id, reply_markup }) => edit(message_id, { reply_markup }),
    answerCallbackQuery({ text }) {
      if (text) telegram.notices.push(text);
      return true;
    },
    setMyCommands({ commands }) {
      telegram.commands = commands;
      return true;
    },
    getFile({ file_id }) {
      const file_size = files.get(file_id)!.length;
      return { file_id, file_size, file_path: `documents/${file_id}` };
    },
    setMessageReaction({ message_id, reaction }) {
      if (reaction[0].emoji === '👀') telegram.eyes.push(message_id);
      return true;
    },
  };
  const content_of = ({ text, rich_message, reply_markup }: any) => ({
    text: rich_message?.markdown ?? text,
    formatted: rich_message !== undefined,
    ...(reply_markup ? { reply_markup } : {}),
  });
  const post_file = async (input: any, as: 'photo' | 'document') => {
    const { name } = input[as] as File;
    const file = { name, as, bytes: Buffer.from(await input[as].arrayBuffer()).toString() };
    return post({ chat_id: Number(input.chat_id), text: '', formatted: false, file });
  };
  const server = createServer(async (request, response) => {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece);
    const body = Buffer.concat(pieces);
    const [, bot, method = '', , file_id = ''] = request.url!.split('/');
    const refuse = (status: number, more = {}) =>
      response.writeHead(status).end(JSON.stringify({ ok: false, error_code: status, ...more }));
    if (bot === 'file') return response.end(files.get(file_id));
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
    const type = request.headers['content-type']!;
    const input = type.startsWith('multipart')
      ? Object.fromEntries(
          await new Response(body, { headers: { 'content-type': type } }).formData(),
        )
      : JSON.parse(String(body));
    const result = await methods[method](input);
    if (result instanceof Refusal) return refuse(400, { description: result.message });
    if (fault === 'cut_after') return request.socket.destroy();
    if (fault === 'no_answer') return;
    response.end(JSON.stringify({ ok: true, result }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  telegram.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return telegram;
}
export type TelegramStandIn = Awaited<ReturnType<typeof start_telegram_stand_in>>;
