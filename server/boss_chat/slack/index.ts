import { randomInt } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { SavedKeys } from '../../connections/keys/index.ts';
import { Signal } from '../../core/changes/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { answer_parts, cut } from '../logic/answer_parts.ts';
import { REFUSED } from '../logic/lines.ts';
import {
  FileNotLoaded,
  type CardButton,
  type CardPress,
  type Place,
  type PlaceCard,
  type PlaceFile,
  type Saved,
  type Taken,
} from '../place.ts';
import { slack_call, SlackRefusal, type SlackCall } from './calls.ts';
import {
  ANSWER_MS,
  CODE_SECONDS,
  DOWN_SECONDS,
  FIRST_WAIT_MS,
  HISTORY_PAGE,
  LONGEST_RESULT,
  LONGEST_TEXT,
  LONGEST_WAIT_MS,
  SLACK_ADDRESS,
  SLACK_KEY,
} from './configuration.ts';
import type {
  SlackCommand,
  SlackEvent,
  SlackFile,
  SlackInteraction,
  SlackLink,
  SlackMessage,
  SlackState,
  SlackTokens,
} from './contracts.ts';
import { hold_line } from './line.ts';
import { card_blocks, form_values, form_view, type FormTarget } from './logic/card.ts';
import { is_from_the_user, message_files, message_text } from './logic/message.ts';

export type { SlackState } from './contracts.ts';
export { slack_routes } from './routes.ts';

const CONNECTED = 'Connected. Write to me here.';
const NOT_POSTED = 'I could not post this here. [Open Regular Staff](/).';
const FILES_NOT_POSTED = 'I could not post the files here. [Open Regular Staff](/).';
const NEW_RIGHTS =
  'The Slack app does not have the right for files. In Regular Staff, open Settings, Connections, The Boss in Slack. Disconnect it, create the app again and connect that one.';
const PRESS_FAILED = 'That did not work. Try again in a minute.';
const ANSWER_EVENT = 'regular_staff_answer';
/** The number of the line that stands in for an answer that Slack refused. */
const REFUSED_PART = -1;
const FILES_PART = -2;
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

interface Handle {
  ts: string;
  /** The text that stands over the buttons. */
  text: string;
  id: string;
}
type Opening = Parameters<Place['open']>[0];
interface Session extends Opening {
  stop: AbortController;
  posts: Set<Promise<unknown>>;
  /** What is settled can come again, live or with the read-back. */
  settled: Set<string>;
  running: Promise<void>;
  unsubscribe(): void;
}
interface Pending {
  code: string;
  ends_at: number;
  tokens: SlackTokens;
  team: string;
  team_name: string;
  bot: string;
  open_slack: string;
  timer: NodeJS.Timeout;
}
export interface SlackSetup {
  saved: Saved;
  saved_keys: SavedKeys;
  changes: Pick<Signal, 'subscribe'>;
  now: () => number;
  home_address: string | null;
  /** Only a test gives another address. */
  slack_address?: string;
}

/** The one direct chat of the User with The Boss in Slack. */
export class SlackPlace implements Place {
  private readonly setup: SlackSetup;
  private readonly call: SlackCall;
  private session: Session | null = null;
  private pending: Pending | null = null;
  private problem: 'key_refused' | 'other_workspace' | 'cannot_post' | null = null;
  private down_since: number | null;
  /** Null until Slack says that the saved key is for the linked workspace and bot. */
  private bot_token: string | null = null;
  /** Null while nothing is linked, so that a home without Slack does not open a key at each write. */
  private key_in_use: string | null = null;
  private again = new AbortController();
  private readonly access_changed = new Signal();

  constructor(setup: SlackSetup) {
    this.setup = setup;
    this.call = slack_call(setup.slack_address ?? SLACK_ADDRESS);
    this.down_since = setup.now();
  }

  open(from: Opening): void {
    const session: Session = {
      ...from,
      stop: new AbortController(),
      posts: new Set(),
      settled: new Set(),
      running: Promise.resolve(),
      unsubscribe: this.setup.changes.subscribe(() => this.follow_the_key()),
    };
    this.problem = null;
    this.bot_token = null;
    this.down_since ??= this.setup.now();
    this.session = session;
    session.running = this.keep_connected(session);
  }
  async close(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.unsubscribe();
    session.stop.abort();
    await Promise.allSettled([session.running, ...session.posts]);
  }
  async post(id: string, text: string, files: readonly PlaceFile[]): Promise<void> {
    const parts = text
      ? answer_parts(text, this.setup.home_address, LONGEST_TEXT).map((markdown_text) => ({
          markdown_text,
        }))
      : [];
    await this.while_open((signal) => this.post_parts(id, files, parts, signal));
  }
  async show(card: PlaceCard): Promise<string | null> {
    const longest = LONGEST_TEXT - LONGEST_RESULT;
    const texts = answer_parts(card.text, this.setup.home_address, longest);
    const last = texts.pop()!;
    const parts = [
      ...texts.map((markdown_text) => ({ markdown_text })),
      card_blocks([last], card.id, card.buttons, card.link),
    ];
    const ts = await this.while_open((signal) =>
      this.post_parts(`card:${card.id}`, card.files, parts, signal),
    );
    return ts && JSON.stringify({ ts, text: last, id: card.id } satisfies Handle);
  }
  async change(handle: string, result: string, buttons: readonly CardButton[]): Promise<void> {
    const { ts, text, id } = JSON.parse(handle) as Handle;
    const [shown = '', more] = cut(result, LONGEST_RESULT - 2);
    const blocks = card_blocks([text, more ? `${shown} …` : shown], id, buttons);
    await this.while_open(async (signal) => {
      const link = this.link();
      if (!link) throw new Error('Slack is not connected');
      // Slack refuses it when the User deleted the card.
      await this.until_answered(link, signal, (token, attempt) =>
        this.call('chat.update', token, { channel: link.chat, ts, ...blocks }, attempt),
      );
    });
  }
  /** A close of the place ends the work and waits for it. */
  private while_open<Result>(work: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
    const session = this.session;
    if (!session) return Promise.reject(new Error('Slack is closed'));
    const posting = work(session.stop.signal).finally(() => session.posts.delete(posting));
    session.posts.add(posting);
    return posting;
  }

  state(): SlackState {
    if (this.pending) {
      const { code, ends_at, team_name, open_slack } = this.pending;
      return { state: 'waiting_for_code', code, ends_at, team_name, open_slack };
    }
    const link = this.link();
    const { problem } = this;
    if (!link)
      return problem === 'cannot_post'
        ? { state: 'not_connected', problem }
        : { state: 'not_connected' };
    const { team_name } = link;
    if (!this.saved_tokens())
      return { state: 'connect_again', team_name, reason: 'key_needs_value' };
    if (problem && problem !== 'cannot_post')
      return { state: 'connect_again', team_name, reason: problem };
    if (this.down_since !== null && this.setup.now() - this.down_since > DOWN_SECONDS)
      return { state: 'no_connection', team_name, since: this.down_since };
    return { state: 'connected', team_name };
  }
  /** Checks both tokens, forgets the old link, and waits for the code in Slack. */
  async connect(tokens: SlackTokens): Promise<SlackState> {
    const bot = await this.check(tokens, 'bot_token', 'xoxb-', 'a bot token', 'auth.test');
    await this.check(tokens, 'app_token', 'xapp-', 'an app-level token', 'apps.connections.open');
    this.disconnect();
    this.pending = {
      code: Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join(''),
      ends_at: this.setup.now() + CODE_SECONDS,
      tokens,
      team: String(bot.team_id),
      team_name: String(bot.team),
      bot: String(bot.user_id),
      open_slack: String(bot.url),
      // It writes nothing, because a write fails while the home rests, and that would end the server.
      timer: setTimeout(() => {
        this.pending = null;
        this.connect_again();
      }, CODE_SECONDS * 1000).unref(),
    };
    this.connect_again();
    return this.state();
  }
  disconnect(): void {
    clearTimeout(this.pending?.timer);
    this.pending = null;
    this.setup.saved.write(null);
    this.setup.saved_keys.set(SLACK_KEY, null);
    this.connect_again();
  }

  private async check(
    tokens: SlackTokens,
    field: keyof SlackTokens,
    start: string,
    name: string,
    method: string,
  ): Promise<Record<string, unknown>> {
    const token = tokens[field];
    if (!token.startsWith(start) || /[^\x21-\x7e]/.test(token))
      throw new PlannerError('validation', `This is not ${name}. It must start with ${start}.`, {
        field,
      });
    try {
      return await this.call(method, token, {}, AbortSignal.timeout(ANSWER_MS));
    } catch (error) {
      const message =
        error instanceof SlackRefusal
          ? 'Slack refused this token.'
          : 'Slack did not answer. Try again.';
      throw new PlannerError('validation', message, { field });
    }
  }
  private link(): SlackLink | null {
    const saved = this.setup.saved.read();
    return saved === null ? null : (JSON.parse(saved) as SlackLink);
  }
  /** Work of an old link must not bring that link back. */
  private change_link(link: SlackLink, change: Partial<SlackLink>): void {
    const current = this.link();
    if (current?.linked !== link.linked) throw new Error('Slack was disconnected');
    this.setup.saved.write(JSON.stringify({ ...current, ...change }));
  }
  /** Another screen or a request of an agent can write this key too, so its form is not sure. */
  private saved_tokens(): SlackTokens | null {
    const secret = this.setup.saved_keys.get(SLACK_KEY);
    if (secret?.kind !== 'fields') return null;
    const { bot_token, app_token } = secret.fields;
    return bot_token && app_token ? { bot_token, app_token } : null;
  }
  private follow_the_key(): void {
    if (this.pending || this.key_in_use === null) return;
    if (JSON.stringify(this.saved_tokens()) !== this.key_in_use) this.connect_again();
  }
  private connect_again(): void {
    this.problem = null;
    this.restart();
  }
  private stop_for(problem: NonNullable<SlackPlace['problem']>): void {
    this.problem = problem;
    this.restart();
  }
  private restart(): void {
    this.bot_token = null;
    this.again.abort();
    this.access_changed.emit();
  }

  private async keep_connected(session: Session): Promise<void> {
    let pause = FIRST_WAIT_MS;
    let logged = false;
    while (!session.stop.signal.aborted) {
      // An answer can still wait with this signal, so only a used one is replaced.
      if (this.again.signal.aborted) this.again = new AbortController();
      const signal = AbortSignal.any([session.stop.signal, this.again.signal]);
      try {
        const linked = this.link() !== null;
        const saved = linked ? this.saved_tokens() : null;
        this.key_in_use = linked ? JSON.stringify(saved) : null;
        const tokens = this.pending?.tokens ?? (this.problem ? null : saved);
        if (!tokens) {
          await aborted(signal);
          continue;
        }
        await this.hold(tokens, session, signal, () => {
          pause = FIRST_WAIT_MS;
          logged = false;
          this.down_since = null;
        });
      } catch (error) {
        if (signal.aborted) continue;
        if (error instanceof SlackRefusal && error.about_the_key) this.stop_for('key_refused');
        else if (!logged) {
          logged = true;
          console.error(`The connection to Slack failed: ${without_secrets(error)}`);
        }
      } finally {
        this.down_since ??= this.setup.now();
      }
      await wait(pause, undefined, { signal }).catch(() => {});
      pause = Math.min(pause * 2, LONGEST_WAIT_MS);
    }
  }
  private async hold(
    { bot_token, app_token }: SlackTokens,
    session: Session,
    signal: AbortSignal,
    connected: () => void,
  ): Promise<void> {
    if (!this.pending) {
      const bot = await this.call('auth.test', bot_token, {}, signal);
      const link = this.link();
      if (bot.team_id !== link?.team || bot.user_id !== link?.bot)
        return this.stop_for('other_workspace');
      this.bot_token = bot_token;
      this.access_changed.emit();
    }
    const { url } = await this.call('apps.connections.open', app_token, {}, signal);
    await hold_line(String(url), signal, {
      opened: async (app_id) => {
        if (this.pending)
          this.pending.open_slack = `https://slack.com/app_redirect?app=${app_id}&team=${this.pending.team}`;
        const link = this.link();
        if (link) {
          const oldest = later(link.settled, slack_time(session.not_before ?? 0));
          for (const message of await this.read_back(bot_token, link.chat, oldest, signal))
            await this.settle(message, link, bot_token, session, signal);
          const recent = await this.newest_page(bot_token, link.chat, link.linked, signal);
          for (const message of recent)
            if (message.ts <= oldest) await this.settle_edit(message, link, session);
        }
        connected();
      },
      event: async (event, received) => {
        const link = this.link();
        const message = event.subtype === 'message_changed' ? event.message : event;
        if (event.type !== 'message' || !message?.ts) received();
        else if (this.pending)
          await this.take_code({ ...event, ...message }, this.pending, received, signal);
        else if (link && event.channel === link.chat) {
          if (message === event)
            await this.settle(message, link, bot_token, session, signal, received);
          else {
            // The read-back gives the present text of a message that is not settled yet.
            const outcome =
              message.ts <= link.settled ? await this.settle_edit(message, link, session) : 'taken';
            received();
            if (outcome === 'refused') await this.say(REFUSED, link, bot_token, signal);
          }
        } else received();
      },
      interaction: (interaction) => {
        const link = this.link();
        if (!link || interaction.user?.id !== link.member) return null;
        return this.interact(interaction, link, bot_token, session, signal);
      },
      command: (command) => {
        const link = this.link();
        if (link && command.user_id === link.member)
          this.command(command, link, bot_token, session, signal);
      },
    });
  }
  private async take_code(
    event: SlackEvent,
    pending: Pending,
    received: () => void,
    signal: AbortSignal,
  ): Promise<void> {
    const sent = (event.text ?? '').toUpperCase().replace(/[^A-Z]/g, '');
    if (event.channel_type !== 'im' || !event.channel || !event.user) return received();
    if (event.user === pending.bot || sent !== pending.code) return received();
    // The timer is late if the computer slept.
    if (this.setup.now() >= pending.ends_at) return received();
    const { team, team_name, bot, tokens } = pending;
    const link: SlackLink = {
      team,
      team_name,
      bot,
      member: event.user,
      chat: event.channel,
      linked: event.ts,
      settled: event.ts,
      answer: null,
    };
    try {
      const text = { channel: link.chat, markdown_text: CONNECTED };
      await this.call('chat.postMessage', tokens.bot_token, text, signal);
    } catch (error) {
      if (!(error instanceof SlackRefusal)) throw error;
      received();
      clearTimeout(pending.timer);
      this.pending = null;
      return this.stop_for('cannot_post');
    }
    signal.throwIfAborted();
    received();
    this.key_in_use = JSON.stringify(tokens);
    this.setup.saved_keys.set(SLACK_KEY, { kind: 'fields', fields: { ...tokens } });
    this.setup.saved.write(JSON.stringify(link));
    clearTimeout(pending.timer);
    this.pending = null;
    this.bot_token = tokens.bot_token;
    this.access_changed.emit();
  }

  /** The saved time moves only after the message is taken, refused, or answered with a line. */
  private async settle(
    message: SlackMessage,
    link: SlackLink,
    token: string,
    session: Session,
    signal: AbortSignal,
    received: () => void = () => {},
  ): Promise<void> {
    const { ts } = message;
    const old = ts <= later(link.linked, slack_time(session.not_before ?? 0));
    const text = message_text(message);
    const files = message_files(message).map((file) => this.place_file(file, token, signal));
    if (!is_from_the_user(message, link) || old || session.settled.has(ts)) return received();
    // Slack sends the event again after 3 seconds, and the read-back also has it.
    if (files.length) received();
    const outcome: Taken =
      text || files.length
        ? await session.take({ id: message_id(link, ts), text, written_at: Number(ts), files })
        : { not_taken: 'I did not take this message, because it has no text and no file.' };
    if (!files.length) received();
    if (outcome === 'taken')
      await this.call(
        'reactions.add',
        token,
        { channel: link.chat, timestamp: ts, name: 'eyes' },
        signal,
      ).catch(() => {});
    else await this.say(outcome === 'refused' ? REFUSED : outcome.not_taken, link, token, signal);
    this.change_link(link, { settled: later(this.link()?.settled ?? ts, ts) });
    session.settled.add(ts);
  }
  /** The shared part knows an edit that it has, and an edit that changed no word. */
  private async settle_edit(
    message: SlackMessage,
    link: SlackLink,
    session: Session,
  ): Promise<Taken> {
    const { ts, edited } = message;
    const text = message_text(message);
    if (!edited || !text || !is_from_the_user(message, link)) return 'taken';
    if (ts <= link.linked || edited.ts <= slack_time(session.not_before ?? 0)) return 'taken';
    const id = message_id(link, ts);
    return await session.take({
      id: `${id}:edit:${edited.ts}`,
      edit_of: id,
      text,
      written_at: Number(edited.ts),
    });
  }
  private place_file(file: SlackFile, token: string, signal: AbortSignal): PlaceFile {
    const name = file.name || file.title || 'file';
    return {
      name,
      ...(file.subtype === 'slack_audio' ? { voice: file.mimetype } : {}),
      load: async () => {
        const address = new URL(file.url_private_download ?? file.url_private!);
        const slack = new URL(this.setup.slack_address ?? SLACK_ADDRESS);
        // The token goes to Slack only.
        if (address.origin !== slack.origin && !/^https:.*\.slack\.com$/.test(address.origin))
          throw new FileNotLoaded(`I cannot load “${name}” from ${address.host}.`);
        const response = await fetch(address, {
          headers: { authorization: `Bearer ${token}` },
          signal,
        });
        if (response.status >= 500 || !response.body)
          throw new Error(`Slack did not give a file (${response.status})`);
        // Without the right for files, Slack answers with its page for a sign-in.
        const is_page = /^text\/html/.test(response.headers.get('content-type') ?? '');
        if (!response.ok || (is_page && file.mimetype !== 'text/html'))
          throw new FileNotLoaded(`I did not get “${name}”. ${NEW_RIGHTS}`);
        const byte_count = Number(response.headers.get('content-length') ?? file.size);
        return { byte_count, bytes: response.body as unknown as AsyncIterable<Uint8Array> };
      },
    };
  }

  // ---- Buttons and forms ---------------------------------------------------------------------

  /** Gives what the confirmation says: an error in the form, or nothing. */
  private interact(
    { type, trigger_id, actions, view }: SlackInteraction,
    link: SlackLink,
    token: string,
    session: Session,
    signal: AbortSignal,
  ): object | null {
    if (type === 'block_actions') {
      const [action] = actions ?? [];
      if (action?.value)
        this.press(
          { card_id: action.value, button_id: action.action_id, values: null },
          { link, token, session, signal, trigger_id },
        );
      return null;
    }
    if (type !== 'view_submission' || !view) return null;
    const { card_id, button_id, required } = JSON.parse(view.private_metadata) as FormTarget;
    const values = form_values(view.state.values, (file) => this.place_file(file, token, signal));
    const missing = required.find((id) => {
      const value = values[id];
      return !value || (!value.chosen.length && !value.words.trim() && !value.files.length);
    });
    if (missing !== undefined) {
      const block = Object.keys(view.state.values).find((id) => id.startsWith(`${missing}:`));
      return { response_action: 'errors', errors: { [block!]: 'Give an answer here.' } };
    }
    this.press({ card_id, button_id, values }, { link, token, session, signal, trigger_id });
    return null;
  }
  private press(
    press: CardPress,
    at: {
      link: SlackLink;
      token: string;
      session: Session;
      signal: AbortSignal;
      trigger_id?: string;
    },
  ): void {
    const { link, token, session, signal, trigger_id } = at;
    this.work_on(session, signal, async () => {
      const pressed = await session.press(press).catch((error: unknown) => {
        console.error('A press in Slack failed', error);
        return { notice: PRESS_FAILED };
      });
      if (pressed === 'done') return;
      if ('form' in pressed) {
        const view = form_view(pressed.form, press.card_id, press.button_id);
        await this.call('views.open', token, { trigger_id: trigger_id!, view }, signal);
      } else {
        const text = pressed.notice;
        const to = { channel: link.chat, user: link.member };
        await this.call('chat.postEphemeral', token, { ...to, text }, signal);
      }
    });
  }
  private command(
    { text = '', trigger_id, response_url }: SlackCommand,
    link: SlackLink,
    token: string,
    session: Session,
    signal: AbortSignal,
  ): void {
    this.work_on(session, signal, async () => {
      const [, name = 'menu', rest = ''] = /^\s*(\S+)?\s*([^]*)$/.exec(text)!;
      const id = `${message_id(link, 'command')}:${trigger_id}`;
      const message = { id, text: rest, written_at: this.setup.now() };
      const answer = async () => {
        const told = await session.command({ name: name.toLowerCase(), message });
        const taken = told ?? (await session.take({ ...message, text: text.trim() }));
        if (taken === 'refused') return REFUSED;
        if (typeof taken === 'object') return 'notice' in taken ? taken.notice : taken.not_taken;
        // Slack shows the words of a command to nobody.
        if (told === null || rest.trim())
          await this.say(
            `You wrote:\n\n${told === null ? text.trim() : rest}`,
            link,
            token,
            signal,
          );
        return null;
      };
      const notice = await answer().catch((error: unknown) => {
        console.error('A command in Slack failed', error);
        return PRESS_FAILED;
      });
      if (notice === null) return;
      await fetch(response_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ response_type: 'ephemeral', text: notice }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]),
      });
    });
  }
  /** Beside the queue of messages. A close of the place waits for it. */
  private work_on(session: Session, signal: AbortSignal, work: () => Promise<void>): void {
    const working = work()
      .catch((error: unknown) => {
        if (!signal.aborted)
          console.error(`A press in Slack got no answer: ${without_secrets(error)}`);
      })
      .finally(() => session.posts.delete(working));
    session.posts.add(working);
  }

  private async say(
    markdown_text: string,
    { chat }: SlackLink,
    token: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.call('chat.postMessage', token, { channel: chat, markdown_text }, signal);
    } catch (error) {
      if (!(error instanceof SlackRefusal) || error.about_the_key) throw error;
    }
  }
  /** Oldest first. Slack gives the newest page first. */
  private async read_back(
    token: string,
    channel: string,
    oldest: string,
    signal: AbortSignal,
  ): Promise<SlackMessage[]> {
    const messages: SlackMessage[] = [];
    let cursor = '';
    do {
      const page = await this.history(token, channel, oldest, cursor, signal);
      messages.push(...page.messages);
      ({ cursor } = page);
    } while (cursor);
    return messages.reverse();
  }
  /** The messages that the User can have changed while the home was off. */
  private async newest_page(token: string, channel: string, oldest: string, signal: AbortSignal) {
    return (await this.history(token, channel, oldest, '', signal)).messages.reverse();
  }
  private async history(
    token: string,
    channel: string,
    oldest: string,
    cursor: string,
    signal: AbortSignal,
  ): Promise<{ messages: SlackMessage[]; cursor: string }> {
    const page = await this.call(
      'conversations.history',
      token,
      { channel, oldest, cursor, limit: String(HISTORY_PAGE), include_all_metadata: 'true' },
      signal,
    );
    const next = page.response_metadata as { next_cursor?: string } | undefined;
    return { messages: page.messages as SlackMessage[], cursor: next?.next_cursor ?? '' };
  }

  /**
   * Gives the time of the last part, or null if Slack refused one. Fails only if the place closes
   * or the User disconnects. Each other fault waits here.
   */
  private async post_parts(
    id: string,
    files: readonly PlaceFile[],
    parts: readonly Record<string, string>[],
    signal: AbortSignal,
  ): Promise<string | null> {
    const link = this.link();
    if (!link) throw new Error('Slack is not connected');
    // Each part carries the ID and its number, so the chat itself tells what is there.
    const started = link.answer?.id === id;
    const since = started ? link.answer!.since : link.settled;
    let saved = started;
    let look = started;
    const there = new Map<unknown, string>();
    const send = async (part: number, content: object, token: string, attempt: AbortSignal) => {
      const metadata = { event_type: ANSWER_EVENT, event_payload: { id, part } };
      const { ts } = await this.call(
        'chat.postMessage',
        token,
        { channel: link.chat, ...content, metadata: JSON.stringify(metadata) },
        attempt,
      );
      there.set(part, String(ts));
    };
    const done = await this.until_answered(link, signal, async (token, attempt) => {
      if (!saved) this.change_link(link, { answer: { id, since } });
      saved = true;
      if (look)
        for (const { metadata, ts } of await this.read_back(token, link.chat, since, attempt))
          if (metadata?.event_type === ANSWER_EVENT && metadata.event_payload?.id === id)
            there.set(metadata.event_payload.part, ts);
      look = true;
      if (there.has(REFUSED_PART)) return true;
      // The files carry no ID. The first text after them says that they are there.
      if (files.length && !there.size) {
        const problem = await this.post_files(files, link, token, attempt);
        if (problem) await send(FILES_PART, { markdown_text: problem }, token, attempt);
      }
      for (const [part, content] of parts.entries())
        if (!there.has(part)) await send(part, content, token, attempt);
      return true;
    });
    if (done === null)
      await this.until_answered(link, signal, (token, attempt) =>
        send(REFUSED_PART, { markdown_text: this.own_line(NOT_POSTED) }, token, attempt),
      );
    return there.has(REFUSED_PART) ? null : (there.get(parts.length - 1) ?? null);
  }
  private own_line(markdown: string): string {
    return answer_parts(markdown, this.setup.home_address, LONGEST_TEXT)[0]!;
  }
  /** Gives a line for the User if Slack refused the files. */
  private async post_files(
    files: readonly PlaceFile[],
    { chat }: SlackLink,
    token: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    const sent: { id: string; title: string }[] = [];
    try {
      for (const file of files) {
        const { byte_count, bytes } = await file.load();
        const { upload_url, file_id } = await this.call(
          'files.getUploadURLExternal',
          token,
          { filename: file.name, length: String(byte_count) },
          signal,
        );
        const response = await fetch(String(upload_url), {
          method: 'POST',
          headers: { 'content-length': String(byte_count) },
          body: bytes as unknown as BodyInit,
          duplex: 'half',
          signal,
        } as RequestInit);
        if (!response.ok) throw new Error(`Slack did not take a file (${response.status})`);
        sent.push({ id: String(file_id), title: file.name });
      }
      await this.call(
        'files.completeUploadExternal',
        token,
        { files: JSON.stringify(sent), channel_id: chat },
        signal,
      );
      return null;
    } catch (error) {
      if (error instanceof FileNotLoaded) return this.own_line(FILES_NOT_POSTED);
      if (!(error instanceof SlackRefusal)) throw error;
      if (error.code === 'missing_scope') return NEW_RIGHTS;
      if (error.about_the_key) throw error;
      return this.own_line(FILES_NOT_POSTED);
    }
  }
  /** Tries until Slack gives a clear answer. Null if it refused. */
  private async until_answered<Result>(
    link: SlackLink,
    signal: AbortSignal,
    work: (token: string, attempt: AbortSignal) => Promise<Result>,
  ): Promise<Result | null> {
    let pause = FIRST_WAIT_MS;
    for (;;) {
      const token = await this.access(link, signal);
      // A disconnect or another key also ends a wait that Slack asked for.
      const attempt = AbortSignal.any([signal, this.again.signal]);
      try {
        return await work(token, attempt);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SlackRefusal)) {
          await wait(pause, undefined, { signal: attempt }).catch(() => {});
          pause = Math.min(pause * 2, LONGEST_WAIT_MS);
        } else if (!error.about_the_key) return null;
        else if (token === this.bot_token) this.stop_for('key_refused');
      }
    }
  }
  /** Waits for a key that Slack accepts for this link. */
  private async access(link: SlackLink, signal: AbortSignal): Promise<string> {
    for (;;) {
      signal.throwIfAborted();
      if (this.link()?.linked !== link.linked) throw new Error('Slack was disconnected');
      if (this.bot_token) return this.bot_token;
      const changed = new AbortController();
      const unsubscribe = this.access_changed.subscribe(() => changed.abort());
      await aborted(AbortSignal.any([signal, changed.signal]));
      unsubscribe();
    }
  }
}

const message_id = ({ team, chat }: SlackLink, ts: string): string => `slack:${team}:${chat}:${ts}`;
/** The address of the line opens it, and a header that is not valid comes back with its token. */
function without_secrets(error: unknown): string {
  const { message, cause } = error instanceof Error ? error : new Error(String(error));
  const code = (cause as { code?: unknown } | undefined)?.code;
  const text = message.replace(/wss?:.*|Bearer .*/is, '[removed]');
  return code ? `${text} (${String(code)})` : text;
}
/** Slack writes a time with six digits after the point, so two of them compare as texts. */
const slack_time = (seconds: number): string => seconds.toFixed(6);
const later = (one: string, other: string): string => (Number(one) > Number(other) ? one : other);
const aborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
