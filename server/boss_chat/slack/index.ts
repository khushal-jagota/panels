import { randomInt } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { SavedKeys } from '../../connections/keys/index.ts';
import { Signal } from '../../core/changes/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { answer_parts } from '../logic/answer_parts.ts';
import { NOT_REACHED } from '../logic/lines.ts';
import type { Place, Saved } from '../place.ts';
import { slack_call, SlackRefusal, type SlackCall } from './calls.ts';
import {
  ANSWER_MS,
  CODE_SECONDS,
  DOWN_SECONDS,
  FIRST_WAIT_MS,
  HISTORY_PAGE,
  LONGEST_TEXT,
  LONGEST_WAIT_MS,
  SLACK_ADDRESS,
  SLACK_KEY,
} from './configuration.ts';
import type { SlackEvent, SlackLink, SlackMessage, SlackState, SlackTokens } from './contracts.ts';
import { hold_line } from './line.ts';
import { is_typed, judge, typed_text } from './logic/message.ts';

export type { SlackState } from './contracts.ts';
export { slack_routes } from './routes.ts';

const CONNECTED = 'Connected. Write to me here.';
const NOT_TAKEN =
  'I did not take this message. Here I can only take text that you type. Send files in Regular Staff.';
const NOT_POSTED = 'I could not post this answer here. [Open Regular Staff](/).';
const ANSWER_EVENT = 'regular_staff_answer';
/** The number of the line that stands in for an answer that Slack refused. */
const REFUSED_PART = -1;
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

type Opening = Parameters<Place['open']>[0];
interface Session extends Opening {
  stop: AbortController;
  posts: Set<Promise<void>>;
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
  post(id: string, text: string): Promise<void> {
    const session = this.session;
    if (!session) return Promise.reject(new Error('Slack is closed'));
    const posting = this.post_answer(id, text, session.stop.signal).finally(() =>
      session.posts.delete(posting),
    );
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
        }
        connected();
      },
      event: async (event, received) => {
        const link = this.link();
        if (event.type !== 'message' || !event.ts) received();
        else if (this.pending) await this.take_code(event, this.pending, received, signal);
        else if (link && event.channel === link.chat)
          await this.settle(event, link, bot_token, session, signal, received);
        else received();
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
    if (!is_typed(event) || sent !== pending.code) return received();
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
    const kind = judge(message, link);
    const old = ts <= later(link.linked, slack_time(session.not_before ?? 0));
    if (!kind || old || session.settled.has(ts)) return received();
    if (kind === 'typed') {
      const outcome = await session.take({
        id: `slack:${link.team}:${link.chat}:${ts}`,
        text: typed_text(message.text ?? ''),
        written_at: Number(ts),
      });
      received();
      if (outcome === 'refused') await this.say(NOT_REACHED, link, token, signal);
      else
        await this.call(
          'reactions.add',
          token,
          { channel: link.chat, timestamp: ts, name: 'eyes' },
          signal,
        ).catch(() => {});
    } else {
      received();
      await this.say(NOT_TAKEN, link, token, signal);
    }
    this.change_link(link, { settled: later(this.link()?.settled ?? ts, ts) });
    session.settled.add(ts);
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
      const page = await this.call(
        'conversations.history',
        token,
        { channel, oldest, cursor, limit: String(HISTORY_PAGE), include_all_metadata: 'true' },
        signal,
      );
      messages.push(...(page.messages as SlackMessage[]));
      cursor = (page.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? '';
    } while (cursor);
    return messages.reverse();
  }

  /** Fails only if the place closes or the User disconnects. Each other fault waits here. */
  private async post_answer(id: string, text: string, signal: AbortSignal): Promise<void> {
    const link = this.link();
    if (!link) throw new Error('Slack is not connected');
    const parts = answer_parts(text, this.setup.home_address, LONGEST_TEXT);
    // Each part carries the ID and its number, so the chat itself tells what is there.
    const started = link.answer?.id === id;
    const since = started ? link.answer!.since : link.settled;
    let saved = started;
    let look = started;
    const there = new Set<unknown>();
    let refused = false;
    let pause = FIRST_WAIT_MS;
    for (;;) {
      const token = await this.access(link, signal);
      // A disconnect or another key also ends a wait that Slack asked for.
      const attempt = AbortSignal.any([signal, this.again.signal]);
      const send = async (part: number, markdown_text: string) => {
        const metadata = { event_type: ANSWER_EVENT, event_payload: { id, part } };
        await this.call(
          'chat.postMessage',
          token,
          { channel: link.chat, markdown_text, metadata: JSON.stringify(metadata) },
          attempt,
        );
        there.add(part);
      };
      try {
        if (!saved) this.change_link(link, { answer: { id, since } });
        saved = true;
        if (look)
          for (const { metadata } of await this.read_back(token, link.chat, since, attempt))
            if (metadata?.event_type === ANSWER_EVENT && metadata.event_payload?.id === id)
              there.add(metadata.event_payload.part);
        look = false;
        if (there.has(REFUSED_PART)) return;
        if (refused)
          return await send(
            REFUSED_PART,
            answer_parts(NOT_POSTED, this.setup.home_address, LONGEST_TEXT)[0]!,
          );
        for (const [part, piece] of parts.entries()) if (!there.has(part)) await send(part, piece);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SlackRefusal)) {
          look = true;
          await wait(pause, undefined, { signal: attempt }).catch(() => {});
          pause = Math.min(pause * 2, LONGEST_WAIT_MS);
        } else if (error.about_the_key) {
          if (token === this.bot_token) this.stop_for('key_refused');
        } else if (refused) return;
        else refused = true;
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
