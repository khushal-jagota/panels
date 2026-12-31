import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { SavedKeys } from '../../connections/keys/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { answer_parts, cut } from '../logic/answer_parts.ts';
import { REFUSED } from '../logic/lines.ts';
import { COMMANDS } from '../logic/commands.ts';
import {
  FileNotLoaded,
  type CardButton,
  type CardPress,
  type FormValues,
  type Place,
  type PlaceCard,
  type PlaceFile,
  type Pressed,
  type Saved,
} from '../place.ts';
import { telegram_call, TelegramRefusal, type TelegramCall } from './calls.ts';
import {
  ALBUM_MS,
  ANSWER_MS,
  CODE_SECONDS,
  DOWN_SECONDS,
  FIRST_WAIT_MS,
  LARGEST_FILE_IN,
  LARGEST_FILE_OUT,
  LARGEST_PICTURE_OUT,
  LONGEST_FORMATTED_TEXT,
  LONGEST_NOTICE,
  LONGEST_PLAIN_TEXT,
  LONGEST_RESULT,
  LONGEST_WAIT_MS,
  MOST_FORM_MESSAGES,
  MOST_OPEN_FORMS,
  POLL_SECONDS,
  TELEGRAM_ADDRESS,
  TELEGRAM_KEY,
} from './configuration.ts';
import type {
  OpenForm,
  TelegramFile,
  TelegramLink,
  TelegramMessage,
  TelegramPress,
  TelegramState,
  TelegramUpdate,
} from './contracts.ts';
import {
  asks_for_words,
  card_keyboard,
  first_question,
  form_of_lost_question,
  is_form_press,
  press_in_form,
  pressed_button,
  question,
  question_text,
  reply_in_form,
  with_answer,
  type Answer,
  type FormStep,
  type Keyboard,
  type Step,
} from './logic/card.ts';
import { command_of, message_files, message_text } from './logic/message.ts';

export type { TelegramState } from './contracts.ts';
export { telegram_routes } from './routes.ts';

const CONNECTED = 'Connected. Write to me here.';
const NOTHING_IN_IT = 'I did not take this message, because it has no text and no file.';
const NOT_POSTED = 'I could not post this here. [Open Regular Staff](/).';
const PRESS_FAILED = 'That did not work. Try again in a minute.';
const ANSWER_CHANGED = 'I use the new answer.';
const FORM_IS_GONE = 'I do not wait for this answer any more. Press the button on the card again.';
/** The number of the bot, a colon and a secret. It goes into an address, so nothing else is let through. */
const KEY_FORM = /^\d+:[\w-]+$/;
/** The Start button sends this, with the code if a link opened the chat. */
const START = /^\/start(?: [\w-]{22})?$/;

type Opening = Parameters<Place['open']>[0];
interface Session extends Opening {
  stop: AbortController;
  posts: Set<Promise<unknown>>;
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
/** The text of a card stays, and the result goes under it. */
interface Handle {
  message_id: number;
  text: string;
  /** False when Telegram refused the form of the text. */
  formatted: boolean;
  id: string;
}

/** The private chat of the User with The Boss in Telegram. */
export class TelegramPlace implements Place {
  private readonly setup: TelegramSetup;
  private readonly call: TelegramCall;
  private session: Session | null = null;
  private pending: Pending | null = null;
  private refused_token: string | null = null;
  private down_since: number | null;
  /** One step of a form at a time, so that no step saves over the answer of another one. */
  private form_step: Promise<unknown> = Promise.resolve();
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
  async post(_id: string, text: string, files: readonly PlaceFile[]): Promise<void> {
    await this.while_open(async (signal) => {
      await this.post_files(files, signal);
      if (text) await this.post_text(text, LONGEST_FORMATTED_TEXT, signal);
    });
  }
  async show({ id, text, files, buttons, link }: PlaceCard): Promise<string | null> {
    return await this.while_open(async (signal) => {
      await this.post_files(files, signal);
      const longest = LONGEST_FORMATTED_TEXT - LONGEST_RESULT;
      const posted = await this.post_text(text, longest, signal, card_keyboard(id, buttons, link));
      if (posted) return JSON.stringify({ ...posted, id } satisfies Handle);
      await this.deliver('sendMessage', { text: this.own_line(NOT_POSTED) }, signal);
      return null;
    });
  }
  async change(handle: string, result: string, buttons: readonly CardButton[]): Promise<void> {
    const { message_id, text, formatted, id } = JSON.parse(handle) as Handle;
    const [shown = '', more] = cut(result, LONGEST_RESULT - 2);
    const said = more ? `${shown} …` : shown;
    const reply_markup = card_keyboard(id, buttons);
    await this.while_open(async (signal) => {
      const content = formatted
        ? { rich_message: { markdown: `${text}\n\n---\n\n${said}` } }
        : { text: `${text}\n\n${said}` };
      const edit = { message_id, reply_markup };
      const done = await this.deliver('editMessageText', { ...edit, ...content }, signal);
      if (done.result || done.refusal.reason.includes('not modified')) return;
      // The User can delete a card, and Telegram can refuse the form of a result.
      await this.deliver('editMessageReplyMarkup', edit, signal);
      const reply_parameters = { message_id, allow_sending_without_reply: true };
      await this.deliver('sendMessage', { text: said, reply_parameters }, signal);
    });
  }
  /** A close of the place ends the work and waits for it. */
  private while_open<Result>(work: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
    const session = this.session;
    if (!session) return Promise.reject(new Error('Telegram is closed'));
    return this.hold(session, work(session.stop.signal));
  }
  private hold<Result>(session: Session, work: Promise<Result>): Promise<Result> {
    const held = work.finally(() => session.posts.delete(held));
    session.posts.add(held);
    return held;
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
    let named_commands: string | null = null;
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
          const ask = (held_for: number) =>
            this.call<TelegramUpdate[]>(
              'getUpdates',
              token!,
              { offset, timeout: held_for, allowed_updates: TAKEN_UPDATES },
              signal,
              held_for * 1000,
            );
          let updates = await ask(timeout);
          this.down_since = null;
          // Without a confirmation, Telegram gives the same ones again, with the rest of an album.
          let last: number | undefined;
          while (updates.at(-1)?.message?.media_group_id && last !== updates.at(-1)!.update_id) {
            last = updates.at(-1)!.update_id;
            await wait(ALBUM_MS, undefined, { signal });
            updates = await ask(0);
          }
          // The User can change the key while Telegram holds the request open.
          if (this.present_token() !== token) continue;
          // The home can stop after the work of an update and before the request that confirms it.
          const settled = updates.findIndex(
            ({ update_id }) => update_id === this.link()?.settled_update,
          );
          if (settled >= 0) offset = updates[settled]!.update_id + 1;
          for (const group of with_whole_albums(updates.slice(settled + 1))) {
            const { message, edited_message, callback_query } = group[0]!;
            if (message)
              await this.settle(
                group.map((update) => update.message!),
                { token, session, signal, update_id: group.at(-1)!.update_id },
              );
            if (edited_message)
              await this.settle_edit(edited_message, {
                ...{ token, session, signal },
                update_id: group[0]!.update_id,
              });
            if (callback_query) this.press(callback_query, { token, session, signal });
            // The next request confirms this. If it failed, Telegram gives it again.
            offset = group.at(-1)!.update_id + 1;
          }
          if (named_commands !== token) {
            named_commands = token;
            await this.call('setMyCommands', token, { commands: BOT_COMMANDS }, signal).catch(
              () => {},
            );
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
  /** Several messages are the files of one album. */
  private async settle(messages: readonly TelegramMessage[], at: UpdateLine): Promise<void> {
    const { token, session, signal } = at;
    const [message] = messages;
    const { chat, from, message_id, date } = message!;
    // Anybody who finds the bot can write to it, also in a group.
    if (chat.type !== 'private' || !from) return;
    const pending = this.waiting();
    if (pending) {
      if (message!.text === `/start ${pending.code}`)
        await this.link_account(from.id, pending, signal);
      return;
    }
    const link = this.link();
    if (from.id !== link?.account || date <= (session.not_before ?? 0)) return;
    const text = messages.map(message_text).filter(Boolean).join('\n\n');
    const saved_files = messages.flatMap(message_files);
    if (!text && !saved_files.length) return this.say(NOTHING_IN_IT, link.account, token, signal);
    if (START.test(text)) return;
    if (message!.reply_to_message && (await this.reply_to_form(messages, text, saved_files, at)))
      return;
    const id = `telegram:${link.bot}:${link.account}:${message_id}`;
    const files = saved_files.map((file) => this.place_file(file, token, signal));
    const written = { id, text, written_at: date, files };
    const command = command_of(text);
    const told =
      command &&
      (await session.command({
        name: command.name,
        message: { ...written, text: command.rest },
      }));
    // A command must not run again after a restart, so this stands before its line.
    if (told && !command!.rest) this.save_settled(at.update_id);
    if (told && told !== 'done') return this.tell(told.notice, link.account, token, signal);
    if (told === 'done' && !command!.rest) return;
    const outcome = told === null ? await session.take(written) : 'taken';
    if (outcome !== 'taken')
      return this.say(
        outcome === 'refused' ? REFUSED : outcome.not_taken,
        link.account,
        token,
        signal,
      );
    const reaction = [{ type: 'emoji', emoji: '👀' }];
    await this.call(
      'setMessageReaction',
      token,
      { chat_id: link.account, message_id, reaction },
      signal,
    ).catch(() => {});
  }
  private async settle_edit(message: TelegramMessage, at: UpdateLine): Promise<void> {
    const { token, session, signal, update_id } = at;
    const link = this.link();
    const { chat, from, message_id, date, edit_date = date } = message;
    if (this.waiting() || chat.type !== 'private' || from?.id !== link?.account || !link) return;
    if (edit_date <= (session.not_before ?? 0)) return;
    if (await this.edit_in_form(message, at)) return;
    const text = message_text(message);
    if (!text) return;
    const id = `telegram:${link.bot}:${link.account}:${message_id}`;
    const outcome = await session.take({
      ...{ id: `${id}:edit:${update_id}`, edit_of: id, text },
      written_at: edit_date,
    });
    if (outcome === 'refused') await this.say(REFUSED, link.account, token, signal);
  }
  private place_file(
    { file_id, name, size, voice }: TelegramFile,
    token: string,
    signal: AbortSignal,
  ): PlaceFile {
    const too_large = () =>
      new FileNotLoaded(
        `I did not take this message. “${name}” is larger than 20 MB, and Telegram gives a bot no larger file. Send it in Regular Staff.`,
      );
    return {
      name,
      ...(voice === undefined ? {} : { voice }),
      load: async () => {
        if (size !== undefined && size > LARGEST_FILE_IN) throw too_large();
        const { file_path, file_size } = await this.call<{ file_path: string; file_size?: number }>(
          'getFile',
          token,
          { file_id },
          signal,
        ).catch((error: unknown) => {
          throw error instanceof TelegramRefusal && !error.about_the_key ? too_large() : error;
        });
        const address = this.setup.telegram_address ?? TELEGRAM_ADDRESS;
        const response = await fetch(`${address}file/bot${token}/${file_path}`, { signal });
        if (!response.ok || !response.body)
          throw new Error(`Telegram did not give a file (${response.status})`);
        return {
          byte_count: Number(response.headers.get('content-length') ?? file_size ?? size),
          bytes: response.body as unknown as AsyncIterable<Uint8Array>,
        };
      },
    };
  }

  // ---- Buttons and forms ---------------------------------------------------------------------

  /** Beside the queue of messages, because an answer can take a while. */
  private press({ id, from, data = '', message }: TelegramPress, at: Line): void {
    const { token, session, signal } = at;
    const link = this.link();
    if (this.waiting() || from.id !== link?.account) return;
    const end = (notice?: string) =>
      this.call(
        'answerCallbackQuery',
        token,
        {
          callback_query_id: id,
          ...(notice && notice.length <= LONGEST_NOTICE ? { text: notice, show_alert: true } : {}),
        },
        signal,
      );
    void this.hold(
      session,
      (async () => {
        if (is_form_press(data)) {
          return this.in_turn(async () => {
            const form = message && this.asked_form(message);
            if (!form) return void (await end(FORM_IS_GONE));
            const step = press_in_form(form, data);
            await end(typeof step.then === 'object' ? step.then.notice : undefined).catch(() => {});
            await this.go_on(form, step, at);
          });
        }
        const { card_id, button_id } = pressed_button(data);
        const pressed = await this.pressed({ card_id, button_id, values: null }, session);
        if (pressed === 'done') return void (await end());
        if ('form' in pressed) {
          await end().catch(() => {});
          const { form } = pressed;
          const asks = first_question(form, 0)!;
          const open: FormStep = {
            ...{ card_id, button_id, form, asks },
            ...{ field: 0, values: {}, messages: {} },
          };
          return this.in_turn(() => this.ask(open, at));
        }
        // Telegram takes no answer to a press that is some time ago, and no long one.
        const told = await end(pressed.notice).then(
          () => pressed.notice.length <= LONGEST_NOTICE,
          () => false,
        );
        if (!told) await this.tell(pressed.notice, link.account, token, signal);
      })().catch((error: unknown) => {
        if (!signal.aborted) console.error('A press in Telegram got no answer', error);
      }),
    );
  }
  private async pressed(press: CardPress, session: Session): Promise<Pressed> {
    return await session.press(press).catch((error: unknown) => {
      console.error('A press in Telegram failed', error);
      return { notice: PRESS_FAILED };
    });
  }
  private in_turn<Result>(step: () => Promise<Result>): Promise<Result> {
    const done = this.form_step.then(step);
    this.form_step = done.catch(() => {});
    return done;
  }
  /** True if the User replied to a question of a form. Such a reply can be a key, so The Boss never gets it. */
  private reply_to_form(
    messages: readonly TelegramMessage[],
    words: string,
    files: TelegramFile[],
    at: UpdateLine,
  ): Promise<boolean> {
    return this.in_turn(async () => {
      const { message_id, reply_to_message } = messages[0]!;
      const asked = reply_to_message!.message_id;
      // Telegram gives a message again if the home did not confirm it. Its answer is saved, but the
      // next question is perhaps not in the chat.
      if (this.is_of_form(message_id)) {
        const form = this.forms().find(
          (open) => open.message_id === null && open.messages[message_id] !== undefined,
        );
        if (form) await this.ask(form, at);
        return true;
      }
      const replies = messages.map((one) => one.message_id);
      const form = this.asked_form(reply_to_message!);
      if (form) await this.go_on(form, reply_in_form(form, { words, files }, replies), at);
      else if (this.is_question(reply_to_message))
        await this.new_answer(asked, { words, files }, replies, at);
      else return false;
      return true;
    });
  }
  /** True if the User changed a reply to a question of a form. */
  private edit_in_form(message: TelegramMessage, at: UpdateLine): Promise<boolean> {
    return this.in_turn(async () => {
      const { message_id, reply_to_message } = message;
      if (!this.is_of_form(message_id) && !this.is_question(reply_to_message)) return false;
      const words = message_text(message);
      // An album is several messages, and a change names one of them.
      const answer = message.media_group_id ? { words } : { words, files: message_files(message) };
      await this.new_answer(message_id, answer, [message_id], at);
      return true;
    });
  }
  /** The home can stop, or lose the line, after Telegram posted a question and before it knows its number. */
  private asked_form(asked: { message_id: number; text?: string }): AskedForm | undefined {
    const { message_id } = asked;
    const forms = this.forms();
    const known = forms.find((open) => open.message_id === message_id);
    if (known) return { ...known, message_id };
    const lost = this.is_of_form(message_id) ? null : form_of_lost_question(forms, asked);
    return lost ? this.save_number(lost, message_id) : undefined;
  }
  private save_number(open: OpenForm, message_id: number): AskedForm {
    const messages = { ...open.messages, [message_id]: open.form.fields[open.field]!.id };
    const asked = { ...open, messages, message_id };
    this.save_forms((forms) => forms.map((one) => (is_same_question(one, open) ? asked : one)));
    return asked;
  }
  private is_of_form(message_id: number): boolean {
    return this.link()?.form_messages?.includes(message_id) ?? false;
  }
  private is_question(message: TelegramMessage['reply_to_message']): boolean {
    if (!message) return false;
    const { message_id, from, text = '' } = message;
    return this.is_of_form(message_id) || (from?.id === this.link()?.bot && asks_for_words(text));
  }
  /** `of` is the question that the form asked before, or the earlier reply to it. */
  private async new_answer(
    of: number,
    answer: Partial<Answer>,
    replies: readonly number[],
    { token, signal, update_id }: UpdateLine,
  ): Promise<void> {
    const form = this.forms().find((open) => open.messages[of] !== undefined);
    if (form)
      this.save_forms((forms) =>
        forms.map((one) =>
          is_same_question(one, form) ? with_answer(one, one.messages[of]!, answer, replies) : one,
        ),
      );
    // Before the line, because a restart must not say it again.
    this.save_settled(update_id);
    await this.say(form ? ANSWER_CHANGED : FORM_IS_GONE, this.link()!.account, token, signal);
  }
  private async go_on(form: AskedForm, { open, then }: Step, at: Line): Promise<void> {
    const { token, session, signal } = at;
    if (typeof then === 'object') return;
    const { message_id, card_id, button_id } = form;
    const chat_id = this.link()!.account;
    if (then === 'same') {
      this.save_forms((forms) =>
        forms.map((one) => (one.message_id === message_id ? { ...one, ...open } : one)),
      );
      const { reply_markup } = question(open);
      const input = { chat_id, message_id, reply_markup };
      await this.call('editMessageReplyMarkup', token, input, signal);
      return;
    }
    const buttons_gone = { chat_id, message_id, reply_markup: card_keyboard('', []) };
    if (form.asks !== 'words')
      await this.call('editMessageReplyMarkup', token, buttons_gone, signal).catch(() => {});
    if (then === 'next' && open.field < open.form.fields.length)
      return this.ask(open, at, message_id);
    if (then === 'next') {
      const values: FormValues = Object.fromEntries(
        Object.entries(open.values).map(([field, value]) => [
          field,
          { ...value, files: value.files.map((file) => this.place_file(file, token, signal)) },
        ]),
      );
      const pressed = await this.pressed({ card_id, button_id, values }, session);
      if (pressed !== 'done' && 'notice' in pressed)
        await this.tell(pressed.notice, chat_id, token, signal);
    }
    this.save_forms((forms) => forms.filter((one) => one.message_id !== message_id), open.messages);
  }
  /** Posts the question of a form. `after` is the question that it follows. */
  private async ask(step: FormStep, { token, signal }: Line, after?: number): Promise<void> {
    const known = [
      ...(this.link()?.form_messages ?? []),
      ...Object.keys(step.messages).map(Number),
    ];
    const open: OpenForm = { ...step, message_id: null, asked_after: Math.max(0, ...known) };
    // Before the question, because the User can answer it as soon as Telegram has it.
    this.save_forms((forms) => [
      ...forms.filter(
        (one) => !(after !== undefined && one.message_id === after) && !is_same_question(one, open),
      ),
      open,
    ]);
    const { message_id } = await this.call<{ message_id: number }>(
      'sendMessage',
      token,
      {
        chat_id: this.link()!.account,
        text: question_text(open),
        reply_markup: question(open).reply_markup,
      },
      signal,
    );
    this.save_number(open, message_id);
  }
  private save_settled(settled_update: number): void {
    const link = this.link();
    if (link)
      this.setup.saved.write(JSON.stringify({ ...link, settled_update } satisfies TelegramLink));
  }
  private forms(): OpenForm[] {
    const sealed = this.link()?.sealed_forms;
    return JSON.parse((sealed && this.setup.saved_keys.unseal(sealed)) || '[]') as OpenForm[];
  }
  /** `ended` holds the messages of a form that is over now. */
  private save_forms(
    change: (forms: OpenForm[]) => OpenForm[],
    ended: OpenForm['messages'] = {},
  ): void {
    const link = this.link();
    if (!link) return;
    const forms = change(this.forms()).slice(-MOST_OPEN_FORMS);
    const messages = [ended, ...forms.map((form) => form.messages)]
      .flatMap(Object.keys)
      .map(Number);
    const form_messages = [...new Set([...(link.form_messages ?? []), ...messages])];
    const sealed_forms = this.setup.saved_keys.seal(JSON.stringify(forms));
    this.setup.saved.write(
      JSON.stringify({
        ...link,
        sealed_forms,
        form_messages: form_messages.slice(-MOST_FORM_MESSAGES),
      } satisfies TelegramLink),
    );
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
  /** A long or formatted text of the home. */
  private async tell(
    markdown: string,
    chat_id: number,
    token: string,
    signal: AbortSignal,
  ): Promise<void> {
    const input = { chat_id, rich_message: { markdown } };
    await this.call('sendRichMessage', token, input, signal).catch((error: unknown) => {
      if (!(error instanceof TelegramRefusal) || error.about_the_key) throw error;
      return this.say(cut(markdown, LONGEST_PLAIN_TEXT)[0]!, chat_id, token, signal);
    });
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

  /**
   * Gives the last message, or null if Telegram refused it. Fails only if the place closes or the
   * User disconnects. Each other fault waits here.
   */
  private async post_text(
    markdown_text: string,
    longest: number,
    signal: AbortSignal,
    keyboard?: Keyboard,
  ): Promise<Omit<Handle, 'id'> | null> {
    const parts = answer_parts(markdown_text, this.setup.home_address, longest);
    let last: Omit<Handle, 'id'> | null = null;
    for (const [index, markdown] of parts.entries()) {
      const at_end = index === parts.length - 1;
      const under = at_end && keyboard?.inline_keyboard.length ? { reply_markup: keyboard } : {};
      const rich = { rich_message: { markdown }, ...under };
      const { result } = await this.deliver('sendRichMessage', rich, signal);
      if (result) {
        last = { message_id: result.message_id, text: markdown, formatted: true };
        continue;
      }
      // Telegram can refuse a form, for example a table with too many columns.
      const pieces = cut(markdown, LONGEST_PLAIN_TEXT - (keyboard ? LONGEST_RESULT : 0));
      for (const [piece, text] of pieces.entries()) {
        const more = piece === pieces.length - 1 ? under : {};
        const plain = await this.deliver('sendMessage', { text, ...more }, signal);
        last = plain.result
          ? { message_id: plain.result.message_id, text, formatted: false }
          : null;
      }
    }
    return last;
  }
  private own_line(markdown: string): string {
    return answer_parts(markdown, this.setup.home_address, LONGEST_PLAIN_TEXT)[0]!;
  }
  private async post_files(files: readonly PlaceFile[], signal: AbortSignal): Promise<void> {
    for (const file of files) {
      const problem = await this.post_file(file, signal);
      if (problem) await this.deliver('sendMessage', { text: this.own_line(problem) }, signal);
    }
  }
  /** Gives a line for the User if the file did not go out. */
  private async post_file({ name, load }: PlaceFile, signal: AbortSignal): Promise<string | null> {
    let file: File;
    try {
      const { byte_count, bytes } = await load();
      if (byte_count > LARGEST_FILE_OUT)
        return `“${name}” is larger than 50 MB, and Telegram takes no larger file from a bot. [Open Regular Staff](/).`;
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for await (const part of bytes) parts.push(new Uint8Array(part));
      file = new File(parts, name);
    } catch (error) {
      if (error instanceof FileNotLoaded) return error.message;
      throw error;
    }
    const is_picture = /\.(?:jpe?g|png|webp)$/i.test(name) && file.size <= LARGEST_PICTURE_OUT;
    if (is_picture && (await this.deliver('sendPhoto', { photo: file }, signal)).result)
      return null;
    // A document keeps each size, and Telegram refuses a photo with too many pixels.
    const { result } = await this.deliver('sendDocument', { document: file }, signal);
    return result ? null : `I could not post “${name}” here. [Open Regular Staff](/).`;
  }
  private async deliver(
    method: string,
    content: Record<string, unknown>,
    stop: AbortSignal,
  ): Promise<Delivered> {
    let pause = FIRST_WAIT_MS;
    for (;;) {
      stop.throwIfAborted();
      const link = this.link();
      if (!link) throw new Error('Telegram was disconnected');
      const signal = AbortSignal.any([stop, this.again.signal]);
      const token = this.usable_token(link);
      if (token)
        try {
          const input = { chat_id: link.account, ...content };
          const result = await this.call<{ message_id: number }>(method, token, input, signal);
          return { result };
        } catch (error) {
          if (error instanceof TelegramRefusal) {
            if (!error.about_the_key) return { result: null, refusal: error };
            this.refused_token = token;
          }
        }
      await wait(pause, undefined, { signal }).catch(() => {});
      pause = Math.min(pause * 2, LONGEST_WAIT_MS);
    }
  }
}
type Delivered =
  | { readonly result: { message_id: number } }
  | { readonly result: null; readonly refusal: TelegramRefusal };
interface Line {
  readonly token: string;
  readonly session: Session;
  readonly signal: AbortSignal;
}
interface UpdateLine extends Line {
  readonly update_id: number;
}
type AskedForm = OpenForm & { message_id: number };
/** A card button has at most one form whose question has no number. */
const is_same_question = (one: OpenForm, other: OpenForm): boolean =>
  one.message_id === other.message_id &&
  (one.message_id !== null || (one.card_id === other.card_id && one.button_id === other.button_id));
const TAKEN_UPDATES = ['message', 'edited_message', 'callback_query'];
const BOT_COMMANDS = Object.entries(COMMANDS).map(([command, { says }]) => ({
  command,
  description: says,
}));
/** Each update stands alone, but the files of an album stand together. */
function with_whole_albums(updates: readonly TelegramUpdate[]): TelegramUpdate[][] {
  const groups: TelegramUpdate[][] = [];
  for (const update of updates) {
    const album = update.message?.media_group_id;
    const last = groups.at(-1);
    if (album && last?.[0]!.message?.media_group_id === album) last.push(update);
    else groups.push([update]);
  }
  return groups;
}
