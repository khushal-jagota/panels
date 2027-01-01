import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { SlackEvent, SlackFile } from '../contracts.ts';

/** What the next call of a method gets in place of its answer. */
export type SlackFault =
  | { error: string }
  | { too_many_for_seconds: number }
  /** The connection breaks, before or after Slack did the work. */
  | 'cut_before'
  | 'cut_after';
export interface StandInMessage extends Omit<SlackEvent, 'blocks'> {
  ts: string;
  reactions: string[];
  blocks?: any[];
}
interface StandInView {
  callback_id: string;
  private_metadata: string;
  title: { text: string };
  blocks: any[];
}
export const STAND_IN_TOKENS = { bot_token: 'xoxb-invented', app_token: 'xapp-invented' };
export const STAND_IN_USER = 'U_USER';
export const STAND_IN_CHAT = 'D_USER';

/**
 * A stand-in for Slack on this machine, with invented data. It takes the hard case: an event that is
 * sent while no line is open is lost. Give its `address` to the Slack part.
 */
export async function start_slack_stand_in() {
  const slack = {
    address: '',
    team: { id: 'T_EXAMPLE', name: 'Example Team' },
    bot: 'U_BOSS',
    tokens: { ...STAND_IN_TOKENS },
    /** The direct chat of the User, oldest first. */
    chat: [] as StandInMessage[],
    calls: [] as string[],
    /** Envelopes that the home did not confirm. */
    unconfirmed: new Map<string, SlackEvent>(),
    /** The line stays open, but nothing arrives and nothing answers. */
    silent: false,
    lines: 0,
    /** Null gives the address of this stand-in. */
    line_address: null as string | null,
    /** What only the User sees, for a short time. */
    ephemeral: [] as string[],
    /** The forms that the app opened, newest last. */
    views: [] as StandInView[],
    /** Without the right for files, Slack gives its page for a sign-in. */
    has_the_right_for_files: true,
    /** The User adds a file to a message. */
    file(name: string, bytes: Uint8Array, marks: Partial<SlackFile> = {}): SlackFile {
      const id = `F_${++count}`;
      files.set(id, { name, bytes });
      const url_private = `${slack.address}files/${id}`;
      return { id, name, size: bytes.length, mimetype: 'text/plain', url_private, ...marks };
    },
    bytes_of: (file: SlackFile): string => Buffer.from(files.get(file.id)!.bytes).toString(),
    /** The User changes a message. A link preview changes it too, without `edited`. */
    change(message: StandInMessage, marks: Partial<SlackEvent>) {
      Object.assign(message, marks);
      const { reactions: _, ...present } = message;
      slack.send({
        ...{ type: 'message', subtype: 'message_changed', ts: next_time() },
        ...{ channel: STAND_IN_CHAT, channel_type: 'im', message: present },
      });
    },
    /** Finds a card by a part of its text, newest first. */
    card(part: string): StandInMessage {
      const found = slack.chat.findLast(({ text, blocks }) => blocks && text!.includes(part));
      if (!found) throw new Error(`No card with ${part}`);
      return found;
    },
    buttons: (message: StandInMessage): string[] => elements(message).map(({ text }) => text.text),
    press(message: StandInMessage, label: string, user = STAND_IN_USER) {
      const { action_id, value } = elements(message).find(({ text }) => text.text === label)!;
      interact({ type: 'block_actions', user: { id: user }, actions: [{ action_id, value }] });
    },
    /** Sends the newest form. A value is words, the names of choices, or files. */
    submit(values: Record<string, string | string[] | SlackFile[]>) {
      const view = slack.views.at(-1)!;
      const filled = view.blocks.map(({ block_id, element }) => {
        const value = values[block_id];
        const [first] = Array.isArray(value) ? value : [];
        const given = typeof value === 'string' ? { value } : {};
        if (typeof first === 'object') Object.assign(given, { files: value });
        else if (first !== undefined) {
          const options = element.options.filter((option: any) =>
            (value as string[]).includes(option.text.text),
          );
          Object.assign(
            given,
            /radio|^static/.test(element.type)
              ? { selected_option: options[0] }
              : { selected_options: options },
          );
        }
        return [block_id, { value: given }];
      });
      const state = { values: Object.fromEntries(filled) };
      interact({ type: 'view_submission', user: { id: STAND_IN_USER }, view: { ...view, state } });
    },
    /** What the home answered to the newest press or form, inside the confirmation. */
    confirmation: null as any,
    /** The User writes `/boss` and these words. */
    command(text: string) {
      const trigger_id = `trigger-${++count}`;
      const response_url = `${slack.address}response`;
      const payload = { command: '/boss', user_id: STAND_IN_USER, text, trigger_id, response_url };
      frame({ envelope_id: `envelope-${++count}`, type: 'slash_commands', payload });
    },
    fail_next(method: string, ...faults: SlackFault[]) {
      failures.set(method, [...(failures.get(method) ?? []), ...faults]);
    },
    /** By default a message that the User types in the direct chat. */
    write(text: string, marks: Partial<Omit<StandInMessage, 'reactions'>> = {}): StandInMessage {
      const message: StandInMessage = {
        type: 'message',
        user: STAND_IN_USER,
        text,
        client_msg_id: `typed-${++count}`,
        ts: next_time(),
        reactions: [],
        ...marks,
      };
      const channel = marks.channel ?? STAND_IN_CHAT;
      if (channel === STAND_IN_CHAT) slack.chat.push(message);
      slack.send({ ...message, channel, channel_type: marks.channel_type ?? 'im' });
      return message;
    },
    send(event: SlackEvent) {
      if (!line) return;
      const envelope_id = `envelope-${++count}`;
      slack.unconfirmed.set(envelope_id, event);
      frame({ envelope_id, type: 'events_api', payload: { event } });
    },
    ask_for_a_new_line() {
      frame({ type: 'disconnect', reason: 'refresh_requested' });
    },
    cut_the_line() {
      line?.terminate();
      line = null;
    },
    /** The texts that the app posted. */
    posted: () => slack.chat.filter(({ user }) => user === slack.bot).map(({ text }) => text),
    async close() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  const files = new Map<string, { name: string; bytes: Uint8Array }>();
  const elements = ({ blocks = [] }: StandInMessage): any[] =>
    blocks.flatMap((block) => (block.type === 'actions' ? block.elements : []));
  const interact = (payload: object) =>
    frame({
      envelope_id: `interaction-${++count}`,
      type: 'interactive',
      payload: { ...payload, trigger_id: `trigger-${++count}` },
    });
  const failures = new Map<string, SlackFault[]>();
  let line: WebSocket | null = null;
  let count = 0;
  let time = Math.floor(Date.now() / 1000);
  const next_time = () => `${++time}.000100`;
  const frame = (value: unknown) => {
    if (!slack.silent) line?.send(JSON.stringify(value));
  };

  const methods: Record<string, (input: URLSearchParams) => Record<string, unknown>> = {
    'auth.test': () => ({
      url: 'https://example.invalid/',
      team: slack.team.name,
      team_id: slack.team.id,
      user_id: slack.bot,
    }),
    'apps.connections.open': () => ({
      url: slack.line_address ?? `${slack.address.replace('http', 'ws')}line`,
    }),
    'conversations.history': (input) => {
      const found = slack.chat
        .filter(({ ts, thread_ts }) => !thread_ts && Number(ts) > Number(input.get('oldest')))
        .reverse();
      const from = Number(input.get('cursor'));
      // Small pages, because the real ones have the same limit in kind.
      const page = found.slice(from, from + 2);
      const next = from + 2 < found.length ? String(from + 2) : '';
      return { messages: page, response_metadata: { next_cursor: next } };
    },
    'chat.postMessage': (input) => {
      const content = content_of(input);
      if (!content) return { ok: false, error: 'invalid_blocks' };
      const ts = next_time();
      const metadata = input.get('metadata');
      slack.chat.push({
        ...{ type: 'message', user: slack.bot, bot_id: 'B_BOSS', ts, reactions: [] },
        ...content,
        ...(metadata ? { metadata: JSON.parse(metadata) } : {}),
      });
      return { ts };
    },
    'chat.update': (input) => {
      const message = slack.chat.find(({ ts }) => ts === input.get('ts'));
      const content = content_of(input);
      if (!message || !content)
        return { ok: false, error: message ? 'invalid_blocks' : 'message_not_found' };
      Object.assign(message, content);
      return {};
    },
    'chat.postEphemeral': (input) => {
      slack.ephemeral.push(input.get('text')!);
      return {};
    },
    'views.open': (input) => {
      const view = JSON.parse(input.get('view')!) as StandInView;
      if (!is_valid_view(view)) return { ok: false, error: 'invalid_arguments' };
      slack.views.push(view);
      return {};
    },
    'files.getUploadURLExternal': (input) => {
      if (!slack.has_the_right_for_files) return { ok: false, error: 'missing_scope' };
      const file_id = `F_${++count}`;
      files.set(file_id, { name: input.get('filename')!, bytes: new Uint8Array() });
      return { file_id, upload_url: `${slack.address}upload/${file_id}` };
    },
    'files.completeUploadExternal': (input) => {
      const sent = JSON.parse(input.get('files')!) as { id: string }[];
      slack.chat.push({
        ...{ type: 'message', user: slack.bot, bot_id: 'B_BOSS', text: '', ts: next_time() },
        ...{ reactions: [], files: sent.map(({ id }) => ({ id, name: files.get(id)!.name })) },
      });
      return {};
    },
    'reactions.add': (input) => {
      slack.chat
        .find(({ ts }) => ts === input.get('timestamp'))
        ?.reactions.push(input.get('name')!);
      return {};
    },
  };
  const server = createServer(async (request, response) => {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece);
    const body = Buffer.concat(pieces);
    const [method = '', file_id = ''] = request.url!.slice(1).split('/');
    if (method === 'upload') {
      files.get(file_id)!.bytes = body;
      return response.end('OK');
    }
    if (method === 'response') {
      slack.ephemeral.push(JSON.parse(String(body)).text);
      return response.end('ok');
    }
    const answer = (value: unknown, status = 200, headers = {}) =>
      response.writeHead(status, headers).end(JSON.stringify(value));
    slack.calls.push(method);
    const token =
      method === 'apps.connections.open' ? slack.tokens.app_token : slack.tokens.bot_token;
    if (request.headers.authorization !== `Bearer ${token}`)
      return answer({ ok: false, error: 'invalid_auth' });
    if (method === 'files') {
      if (slack.has_the_right_for_files) return response.end(files.get(file_id)!.bytes);
      return response.writeHead(200, { 'content-type': 'text/html' }).end('<html>Sign in</html>');
    }
    const fault = failures.get(method)?.shift();
    if (fault === 'cut_before') return request.socket.destroy();
    if (typeof fault === 'object')
      return 'error' in fault
        ? answer({ ok: false, error: fault.error })
        : answer({ ok: false, error: 'ratelimited' }, 429, {
            'retry-after': String(fault.too_many_for_seconds),
          });
    const result = methods[method]?.(new URLSearchParams(String(body)));
    if (fault === 'cut_after') return request.socket.destroy();
    answer(result ? { ok: true, ...result } : { ok: false, error: 'unknown_method' });
  });
  const sockets = new WebSocketServer({ server, autoPong: false });
  sockets.on('connection', (socket) => {
    line = socket;
    slack.lines++;
    socket.on('ping', (data) => {
      if (!slack.silent) socket.pong(data);
    });
    socket.on('message', (data) => {
      const { envelope_id, payload = null } = JSON.parse(String(data));
      if (envelope_id.startsWith('interaction')) slack.confirmation = payload;
      slack.unconfirmed.delete(envelope_id);
    });
    socket.on('close', () => {
      if (line === socket) line = null;
    });
    frame({ type: 'hello', connection_info: { app_id: 'A_BOSS' } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  slack.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return slack;
}
export type SlackStandIn = Awaited<ReturnType<typeof start_slack_stand_in>>;

const is_short = (text: { text: string }, longest: number) =>
  text.text.length > 0 && text.text.length <= longest;
/** Null when Slack refuses the blocks. */
function content_of(input: URLSearchParams): { text: string; blocks?: any[] } | null {
  const markdown = input.get('markdown_text');
  if (markdown !== null) return markdown.length <= 12_000 ? { text: markdown } : null;
  const blocks = JSON.parse(input.get('blocks')!) as any[];
  const text = blocks.flatMap((block) => (block.type === 'markdown' ? [block.text] : []));
  const rows = blocks.filter(({ type }) => type === 'actions').map(({ elements }) => elements);
  const is_valid =
    blocks.length <= 50 &&
    text.join('').length <= 12_000 &&
    rows.every(
      (row) =>
        row.length > 0 &&
        row.length <= 25 &&
        new Set(row.map(({ action_id }: any) => action_id)).size === row.length &&
        row.every((button: any) => is_short(button.text, 75)),
    );
  return is_valid ? { text: text.join('\n'), blocks } : null;
}
const is_valid_view = ({ title, blocks }: StandInView): boolean =>
  is_short(title, 24) &&
  blocks.every(({ label, element }) => {
    const { type, options = [] } = element;
    const most = /radio|checkboxes/.test(type) ? 10 : 100;
    return (
      is_short(label, 2000) &&
      (!element.options || (options.length > 0 && options.length <= most)) &&
      options.every(({ text }: any) => is_short(text, 75))
    );
  });
