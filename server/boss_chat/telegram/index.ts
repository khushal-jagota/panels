import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { SavedKeys } from '../../connections/keys/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { answer_parts, cut } from '../logic/answer_parts.ts';
import { NOT_REACHED } from '../logic/lines.ts';
import type { Place, Saved } from '../place.ts';
import { telegram_call, TelegramRefusal, type TelegramCall } from './calls.ts';
import {
  ANSWER_MS,
  CODE_SECONDS,
  DOWN_SECONDS,
  FIRST_WAIT_MS,
  LONGEST_FORMATTED_TEXT,
  LONGEST_PLAIN_TEXT,
  LONGEST_WAIT_MS,
  POLL_SECONDS,
  TELEGRAM_ADDRESS,
  TELEGRAM_KEY,
} from './configuration.ts';
import type { TelegramLink, TelegramMessage, TelegramState, TelegramUpdate } from './contracts.ts';

export type { TelegramState } from './contracts.ts';
export { telegram_routes } from './routes.ts';

const CONNECTED = 'Connected. Write to me here.';
const NOT_TAKEN =
  'I did not take this message. Here I can only take text. Send files in Regular Staff.';
/** The number of the bot, a colon and a secret. It goes into an address, so nothing else is let through. */
const KEY_FORM = /^\d+:[\w-]+$/;
/** The Start button sends this, with the code if a link opened the chat. */
const START = /^\/start(?: [\w-]{22})?$/;

type Opening = Parameters<Place['open']>[0];
interface Session extends Opening {
  stop: AbortController;
  posts: Set<Promise<void>>;
  running: Promise<void>;
}
interface Pending {
  code: string;
  ends_at: number;
  token: string;
  bot: number;
  bot_name: string;
}
export interface TelegramSetup {
  saved: Saved;
  saved_keys: SavedKeys;
  now: () => number;
  home_address: string | null;
  /** Only a test gives another address. */
  telegram_address?: string;
}

/** The private chat of the User with The Boss in Telegram. */
export class TelegramPlace implements Place {
  private readonly setup: TelegramSetup;
  private readonly call: TelegramCall;
  private session: Session | null = null;
  private pending: Pending | null = null;
  private refused_token: string | null = null;
  private down_since: number | null;
  /** Ends each call and each wait when the User connects or disconnects. */
  private again = new AbortController();

  constructor(setup: TelegramSetup) {
    this.setup = setup;
    this.call = telegram_call(setup.telegram_address ?? TELEGRAM_ADDRESS);
    this.down_since = setup.now();
  }

  open(from: Opening): void {
    const session: Session = {
      ...from,
      stop: new AbortController(),
      posts: new Set(),
      running: Promise.resolve(),
    };
    this.refused_token = null;
    this.down_since ??= this.setup.now();
    this.session = session;
    session.running = this.keep_asking(session);
  }
  async close(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.stop.abort();
    await Promise.allSettled([session.running, ...session.posts]);
  }
  /** After an unknown result it posts again, so a text can rarely be there two times. */
  post(_id: string, text: string): Promise<void> {
    const session = this.session;
    if (!session) return Promise.reject(new Error('Telegram is closed'));
    const posting = this.post_answer(text, session.stop.signal).finally(() =>
      session.posts.delete(posting),
    );
    session.posts.add(posting);
    return posting;
  }

  state(): TelegramState {
    const pending = this.waiting();
    if (pending) {
      const { ends_at, bot_name, code } = pending;
      const open_telegram = `https://t.me/${bot_name}?start=${code}`;
      return { state: 'waiting_for_code', ends_at, bot_name, open_telegram };
    }
    const link = this.link();
    if (!link) return { state: 'not_connected' };
    const { bot_name } = link;
    const token = this.saved_token(link);
    if (!token) return { state: 'connect_again', bot_name, reason: 'key_needs_value' };
    if (token === this.refused_token)
      return { state: 'connect_again', bot_name, reason: 'key_refused' };
    if (this.down_since !== null && this.setup.now() - this.down_since > DOWN_SECONDS)
      return { state: 'no_connection', bot_name, since: this.down_since };
    return { state: 'connected', bot_name };
  }
  /** Checks the key, forgets the old link, and waits for the Start button in Telegram. */
  async connect(token: string): Promise<TelegramState> {
    const refuse = (message: string) => new PlannerError('validation', message, { field: 'token' });
    if (!KEY_FORM.test(token))
      throw refuse('This is not the key of a bot. Copy the whole key from BotFather.');
    let bot: { id: number; username: string };
    try {
      const signal = AbortSignal.timeout(ANSWER_MS);
      bot = await this.call('getMe', token, {}, signal);
      // A bot that another program used can have one, and then it gives the home no messages.
      await this.call('deleteWebhook', token, {}, signal);
    } catch (error) {
      throw refuse(
        error instanceof TelegramRefusal
          ? 'Telegram refused this key.'
          : 'Telegram did not answer. Try again.',
      );
    }
    this.disconnect();
    this.pending = {
      code: randomBytes(16).toString('base64url'),
      ends_at: this.setup.now() + CODE_SECONDS,
      token,
      bot: bot.id,
      bot_name: bot.username,
    };
    return this.state();
  }
  disconnect(): void {
    this.pending = null;
    this.setup.saved.write(null);
    this.setup.saved_keys.set(TELEGRAM_KEY, null);
    this.refused_token = null;
    this.again.abort();
    this.again = new AbortController();
  }

  private waiting(): Pending | null {
    if (this.pending && this.setup.now() >= this.pending.ends_at) this.pending = null;
    return this.pending;
  }
  private link(): TelegramLink | null {
    const saved = this.setup.saved.read();
    return saved === null ? null : (JSON.parse(saved) as TelegramLink);
  }
  /** Another screen can write this key too, so its form and its bot are not sure. */
  private saved_token(link: TelegramLink): string | null {
    const secret = this.setup.saved_keys.get(TELEGRAM_KEY);
    if (secret?.kind !== 'bearer' || !KEY_FORM.test(secret.token)) return null;
    return secret.token.startsWith(`${link.bot}:`) ? secret.token : null;
  }
  /** Null while there is no key that Telegram can accept. */
  private usable_token(link: TelegramLink): string | null {
    const token = this.saved_token(link);
    return token === this.refused_token ? null : token;
  }

  private present_token(): string | null {
    const link = this.link();
    return this.waiting()?.token ?? (link && this.usable_token(link));
  }

  private async keep_asking(session: Session): Promise<void> {
    let pause = FIRST_WAIT_MS;
    let logged = false;
    let asked_bot: string | undefined;
    let offset = 0;
    while (!session.stop.signal.aborted) {
      const signal = AbortSignal.any([session.stop.signal, this.again.signal]);
      let token: string | null = null;
      try {
        token = this.present_token();
        if (token) {
          // The numbers of the updates belong to the bot, and a renewed key keeps them.
          const [bot] = token.split(':');
          if (bot !== asked_bot) offset = 0;
          asked_bot = bot;
          // The first answer comes at once, so that Settings soon knows that the line works.
          const timeout = this.down_since === null ? POLL_SECONDS : 0;
          const updates = await this.call<TelegramUpdate[]>(
            'getUpdates',
            token,
            { offset, timeout, allowed_updates: ['message'] },
            signal,
            timeout * 1000,
          );
          this.down_since = null;
          // The User can change the key while Telegram holds the request open.
          if (this.present_token() !== token) continue;
          for (const { update_id, message } of updates) {
            if (message) await this.settle(message, token, session, signal);
            // The next request confirms this message. If it failed, Telegram gives it again.
            offset = update_id + 1;
          }
          pause = FIRST_WAIT_MS;
          logged = false;
          continue;
        }
      } catch (error) {
        if (signal.aborted) continue;
        if (error instanceof TelegramRefusal && error.about_the_key) this.refused_token = token;
        else {
          this.down_since ??= this.setup.now();
          if (!logged) {
            logged = true;
            const { message, cause } = error instanceof Error ? error : new Error(String(error));
            const code = (cause as { code?: unknown } | undefined)?.code;
            console.error(
              `The connection to Telegram failed: ${message}${code ? ` (${code})` : ''}`,
            );
          }
        }
      }
      await wait(pause, undefined, { signal }).catch(() => {});
      pause = Math.min(pause * 2, LONGEST_WAIT_MS);
    }
  }
  private async settle(
    message: TelegramMessage,
    token: string,
    session: Session,
    signal: AbortSignal,
  ): Promise<void> {
    const { chat, from, text, message_id } = message;
    // Anybody who finds the bot can write to it, also in a group.
    if (chat.type !== 'private' || !from) return;
    const pending = this.waiting();
    if (pending) {
      if (text === `/start ${pending.code}`) await this.link_account(from.id, pending, signal);
      return;
    }
    const link = this.link();
    if (from.id !== link?.account || message.date <= (session.not_before ?? 0)) return;
    if (!text) return this.say(NOT_TAKEN, link.account, token, signal);
    if (START.test(text)) return;
    const outcome = await session.take({
      id: `telegram:${link.bot}:${link.account}:${message_id}`,
      text: message.forward_origin ? `Forwarded:\n\n${text}` : text,
      written_at: message.date,
    });
    if (outcome === 'refused') return this.say(NOT_REACHED, link.account, token, signal);
    const reaction = [{ type: 'emoji', emoji: '👀' }];
    await this.call(
      'setMessageReaction',
      token,
      { chat_id: link.account, message_id, reaction },
      signal,
    ).catch(() => {});
  }
  private async link_account(
    account: number,
    { token, bot, bot_name }: Pending,
    signal: AbortSignal,
  ): Promise<void> {
    await this.say(CONNECTED, account, token, signal);
    signal.throwIfAborted();
    this.setup.saved_keys.set(TELEGRAM_KEY, { kind: 'bearer', token });
    this.setup.saved.write(JSON.stringify({ bot, bot_name, account } satisfies TelegramLink));
    this.pending = null;
  }
  private async say(
    text: string,
    chat_id: number,
    token: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.call('sendMessage', token, { chat_id, text }, signal);
    } catch (error) {
      if (!(error instanceof TelegramRefusal) || error.about_the_key) throw error;
    }
  }

  /** Fails only if the place closes or the User disconnects. Each other fault waits here. */
  private async post_answer(answer: string, signal: AbortSignal): Promise<void> {
    const parts = answer_parts(answer, this.setup.home_address, LONGEST_FORMATTED_TEXT);
    for (const markdown of parts) {
      if (await this.deliver('sendRichMessage', { rich_message: { markdown } }, signal)) continue;
      // Telegram can refuse a form, for example a table with too many columns.
      for (const text of cut(markdown, LONGEST_PLAIN_TEXT))
        await this.deliver('sendMessage', { text }, signal);
    }
  }
  /** False if Telegram refused the text. */
  private async deliver(
    method: string,
    content: Record<string, unknown>,
    stop: AbortSignal,
  ): Promise<boolean> {
    let pause = FIRST_WAIT_MS;
    for (;;) {
      stop.throwIfAborted();
      const link = this.link();
      if (!link) throw new Error('Telegram was disconnected');
      const signal = AbortSignal.any([stop, this.again.signal]);
      const token = this.usable_token(link);
      if (token)
        try {
          await this.call(method, token, { chat_id: link.account, ...content }, signal);
          return true;
        } catch (error) {
          if (error instanceof TelegramRefusal) {
            if (!error.about_the_key) return false;
            this.refused_token = token;
          }
        }
      await wait(pause, undefined, { signal }).catch(() => {});
      pause = Math.min(pause * 2, LONGEST_WAIT_MS);
    }
  }
}
