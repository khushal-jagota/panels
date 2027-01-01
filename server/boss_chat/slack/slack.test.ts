import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { registerArea } from '../../core/authority/register.ts';
import { Signal } from '../../core/changes/index.ts';
import { buildClock } from '../../core/clock.ts';
import { loadConfig } from '../../core/config.ts';
import { installCompatibility } from '../../core/http/compatibility.ts';
import { installMiddleware } from '../../core/http/middleware.ts';
import { launch_headers } from '../../testing/launch_identity.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import { answer_parts } from '../logic/answer_parts.ts';
import { one } from '../content.ts';
import {
  FileNotLoaded,
  type CardForm,
  type Place,
  type PlaceCard,
  type PlaceFile,
} from '../place.ts';
import { SLACK_KEY } from './configuration.ts';
import type { SlackLink } from './contracts.ts';
import { SlackPlace, slack_routes } from './index.ts';
import { plain_text } from './logic/message.ts';
import {
  STAND_IN_CHAT,
  STAND_IN_TOKENS,
  STAND_IN_USER,
  start_slack_stand_in,
  type SlackStandIn,
} from './testing/slack_stand_in.ts';

vi.mock('./configuration.ts', async (original) => ({
  ...(await original<typeof import('./configuration.ts')>()),
  FIRST_WAIT_MS: 20,
  LONGEST_WAIT_MS: 60,
  PING_MS: 80,
}));

type Opening = Parameters<Place['open']>[0];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const until = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 5 });

/** A home with invented data. `taken` stands for the messages that the shared part saved. */
async function home() {
  const slack = await start_slack_stand_in();
  const root = mkdtempSync(join(tmpdir(), 'boss-slack-'));
  const changes = new Signal();
  const database = fixture({ onChange: () => changes.emit() });
  const saved_keys = saved_keys_at(database, join(root, 'db.sqlite'));
  const kept = { text: null as string | null, now: Math.floor(Date.now() / 1000) };
  const write = vi.fn((value: string | null) => void (kept.text = value));
  const place = () =>
    new SlackPlace({
      saved: { read: () => kept.text, write },
      saved_keys,
      changes,
      now: () => kept.now,
      home_address: 'https://home.example',
      slack_address: slack.address,
    });
  const taken = new Map<string, string>();
  const take = vi.fn<Opening['take']>(async ({ id, text }) => {
    if (!taken.has(id)) taken.set(id, text);
    return 'taken';
  });
  const press = vi.fn<Opening['press']>(async () => 'done');
  const command = vi.fn<Opening['command']>(async () => null);
  const world = {
    slack,
    kept,
    database,
    saved_keys,
    take,
    press,
    command,
    write,
    place: place(),
    texts: () => [...taken.values()],
    link: () => JSON.parse(kept.text!) as SlackLink,
    open: (not_before: number | null = null) =>
      world.place.open({ take, press, command, not_before }),
    /** The home stops and starts again. Only the saved text and the key stay. */
    async restart(while_off = () => {}, not_before: number | null = null) {
      await world.place.close();
      while_off();
      world.place = place();
      world.open(not_before);
    },
    async connect() {
      const state = await world.place.connect({ ...STAND_IN_TOKENS });
      if (state.state !== 'waiting_for_code') throw new Error('no code');
      return state.code;
    },
    async connected() {
      world.open();
      const code = await world.connect();
      await until(() => expect(slack.lines).toBeGreaterThan(0));
      slack.write(code);
      await until(() => expect(world.place.state().state).toBe('connected'));
      await until(() => expect(slack.posted()).toEqual(['Connected. Write to me here.']));
      slack.chat.length = 0;
    },
  };
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => slack.close(),
    () => world.place.close(),
  );
  return world;
}
const last = (slack: SlackStandIn) => slack.chat.at(-1)!;

// Risk: a stranger becomes the person whose words The Boss follows.
test('only the newest code in a direct chat links Slack', async () => {
  const { place, slack, connect, open, saved_keys, kept, texts, link } = await home();
  open();
  await expect(place.connect({ ...STAND_IN_TOKENS, bot_token: 'xoxp-invented' })).rejects.toThrow(
    'This is not a bot token. It must start with xoxb-.',
  );
  await expect(place.connect({ ...STAND_IN_TOKENS, app_token: 'xapp-other' })).rejects.toThrow(
    'Slack refused this token.',
  );
  expect(place.state()).toEqual({ state: 'not_connected' });

  const old_code = await connect();
  let code = await connect();
  await until(() =>
    expect(place.state()).toMatchObject({
      state: 'waiting_for_code',
      team_name: 'Example Team',
      open_slack: 'https://slack.com/app_redirect?app=A_BOSS&team=T_EXAMPLE',
    }),
  );
  slack.write(old_code);
  slack.write(code, { channel_type: 'channel' });
  kept.now += 15 * 60;
  slack.write(code);
  await until(() => expect(slack.unconfirmed.size).toBe(0));
  expect(place.state().state).toBe('waiting_for_code');
  expect(kept.text).toBeNull();
  expect(saved_keys.get(SLACK_KEY)).toBeNull();

  // The tokens are of two apps, so the bot cannot post in the chat that the code came from.
  code = await connect();
  await until(() =>
    expect(place.state()).toMatchObject({ open_slack: expect.stringContaining('A_BOSS') }),
  );
  slack.fail_next('chat.postMessage', { error: 'channel_not_found' });
  slack.write(code);
  await until(() =>
    expect(place.state()).toEqual({ state: 'not_connected', problem: 'cannot_post' }),
  );
  expect(kept.text).toBeNull();

  code = await connect();
  await until(() =>
    expect(place.state()).toMatchObject({ open_slack: expect.stringContaining('A_BOSS') }),
  );
  const { lines } = slack;
  // A program with the login of the User counts as the User.
  slack.write(`${code.slice(0, 4)} ${code.slice(4)}`.toLowerCase(), {
    ...{ app_id: 'A_OTHER', client_msg_id: undefined },
  });
  await until(() => expect(slack.posted()).toEqual(['Connected. Write to me here.']));
  await until(() =>
    expect(place.state()).toEqual({ state: 'connected', team_name: 'Example Team' }),
  );
  expect(link()).toMatchObject({ member: STAND_IN_USER, chat: STAND_IN_CHAT });
  expect(slack.lines).toBe(lines);
  expect(texts()).toEqual([]);

  place.disconnect();
  expect(place.state()).toEqual({ state: 'not_connected' });
  expect([kept.text, saved_keys.get(SLACK_KEY)]).toEqual([null, null]);
});

const read = async (files: readonly PlaceFile[] = []) =>
  Promise.all(
    files.map(async ({ load }) => {
      const parts: Uint8Array[] = [];
      for await (const part of (await load()).bytes) parts.push(part);
      return Buffer.concat(parts).toString();
    }),
  );

// Risk: The Boss does not get words or files of the User, or it gets the words of another person.
test('The Boss gets each message, file and change of the User, live and read back', async () => {
  const { slack, connected, restart, take } = await home();
  await connected();
  const got: string[] = [];
  take.mockImplementation(async ({ text, files, edit_of }) => {
    got.push([edit_of ? 'edit' : '', text, ...(await read(files))].filter(Boolean).join(' | '));
    return 'taken';
  });
  const write_all = () => {
    slack.write('typed');
    slack.write('by a program', { app_id: 'A_OTHER', client_msg_id: undefined, bot_id: 'B_OTHER' });
    slack.write('', { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'in blocks' } }] });
    slack.write('see', { attachments: [{ is_share: true, text: 'the plan' }] });
    slack.write('a link', { attachments: [{ text: 'preview' }] });
    slack.write('two files', {
      subtype: 'file_share',
      files: [slack.file('a.txt', Buffer.from('A')), slack.file('b.txt', Buffer.from('B'))],
    });
    slack.write('', { subtype: 'file_share', files: [slack.file('c.txt', Buffer.from('C'))] });
    slack.write('another person', { user: 'U_OTHER' });
    slack.write('another chat', { user: 'U_OTHER', channel: 'D_OTHER' });
  };
  const all = [
    ...['typed', 'by a program', 'in blocks', 'see\n\nForwarded:\n\nthe plan', 'a link'],
    ...['two files | A | B', 'C'],
  ];
  write_all();
  await until(() => expect(got).toEqual(all));
  await until(() =>
    expect(slack.chat.filter(({ reactions }) => reactions.length)).toHaveLength(all.length),
  );
  expect(slack.posted()).toEqual([]);
  const [typed] = slack.chat;
  const [{ id, written_at }] = take.mock.calls[0]!;
  expect(id).toBe(`slack:T_EXAMPLE:${STAND_IN_CHAT}:${typed!.ts}`);
  expect(written_at).toBe(Number(typed!.ts));

  got.length = 0;
  // Slack also sends a change when a link gets its preview.
  slack.change(typed!, { attachments: [{ text: 'preview' }] });
  slack.change(typed!, { text: 'typed again', edited: { user: STAND_IN_USER, ts: later(typed!) } });
  await until(() => expect(got).toEqual(['edit | typed again']));
  expect(take.mock.lastCall![0].edit_of).toBe(id);

  got.length = 0;
  await restart(write_all);
  await until(() => expect(got).toEqual(all));
  got.length = 0;
  const c = slack.chat.findLast(({ files }) => files)!;
  await restart(() => Object.assign(c, { text: 'changed', edited: { ts: later(c) } }));
  await until(() => expect(got).toEqual(['edit | changed']));

  // An app from before files cannot load them.
  slack.has_the_right_for_files = false;
  slack.write('see this', { files: [slack.file('d.txt', Buffer.from('D'))] });
  take.mockImplementation(async ({ files }) =>
    read(files).then(
      () => 'taken' as const,
      (error: Error) => ({ not_taken: error instanceof FileNotLoaded ? error.message : 'other' }),
    ),
  );
  await until(() =>
    expect(slack.posted().at(-1)).toMatch(/^I did not get “d.txt”.*create the app again/),
  );
});
const later = ({ ts }: { ts: string }) => (Number(ts) + 0.5).toFixed(6);

const FORM: CardForm = {
  title: 'A very long title of a form',
  submit: 'Send',
  fields: [
    {
      ...{ id: 'q0', label: 'Which colors?', several: true, words: true, files: true },
      ...{
        choices: ['Red', 'Blue'].map((label, at) => ({ id: `o${at}`, label })),
        optional: false,
      },
    },
  ],
};
const file = (name: string, bytes: string): PlaceFile => ({
  name,
  load: async () => ({ byte_count: bytes.length, bytes: one(Buffer.from(bytes)) }),
});

// Risk: the User cannot decide in Slack: a card without its end or buttons, a dead form or command.
test('a card with files, its form, its result and the commands work in Slack', async () => {
  const world = await home();
  const { slack, press, command, connected, restart } = world;
  await connected();
  const text = `${'long '.repeat(3000)}end of the plan`;
  const card: PlaceCard = {
    ...{ id: 'card1', text, files: [file('plan.png', 'pixels')] },
    buttons: [
      { id: 'yes', label: 'Approve', look: 'yes' },
      { id: 'form', label: 'Answer' },
    ],
    link: { label: 'Open', url: 'https://home.example/x' },
  };
  slack.fail_next('chat.postMessage', 'cut_after');
  const handle = await world.place.show(card);
  const [pictures, first, last] = slack.chat;
  expect(slack.chat).toHaveLength(3);
  expect(pictures!.files!.map(({ name }) => name)).toEqual(['plan.png']);
  expect(slack.bytes_of(pictures!.files![0]!)).toBe('pixels');
  expect(first!.text! + last!.text!).toBe(text);
  expect(slack.buttons(last!)).toEqual(['Approve', 'Answer', 'Open']);

  slack.press(last!, 'Approve', 'U_OTHER');
  slack.press(last!, 'Approve');
  await until(() =>
    expect(press.mock.calls).toEqual([[{ card_id: 'card1', button_id: 'yes', values: null }]]),
  );
  press.mockResolvedValueOnce({ form: FORM });
  slack.press(last!, 'Answer');
  await until(() => expect(slack.views).toHaveLength(1));
  slack.submit({});
  await until(() => expect(slack.confirmation).toMatchObject({ response_action: 'errors' }));
  // The form of Slack stays open while the home starts again.
  await restart();
  await until(() => expect(slack.lines).toBe(2));
  press.mockResolvedValueOnce({ notice: 'This is settled already.' });
  slack.submit({
    'q0:chosen': ['Blue'],
    'q0:words': 'and gold',
    'q0:files': [slack.file('x', Buffer.from('X'))],
  });
  await until(() => expect(slack.ephemeral).toEqual(['This is settled already.']));
  const { values } = press.mock.lastCall![0];
  expect(values!.q0).toMatchObject({ chosen: ['o1'], words: 'and gold' });
  expect(await read(values!.q0!.files)).toEqual(['X']);

  await world.place.change(handle!, 'You answered: Blue', []);
  expect(slack.card('You answered: Blue')).toBe(last);
  expect(last!.text).toContain('end of the plan');
  expect(slack.buttons(last!)).toEqual([]);

  command.mockResolvedValueOnce({ notice: 'Stopped.' });
  slack.command('stop');
  await until(() => expect(slack.ephemeral.at(-1)).toBe('Stopped.'));
  slack.command('what is new?');
  await until(() => expect(slack.posted().at(-1)).toBe('You wrote:\n\nwhat is new?'));
  expect(world.texts()).toEqual(['what is new?']);
});

// Risk: a message is lost or taken two times when the line breaks, the home is off, or Slack repeats.
test('each message arrives one time and in order through breaks and silence', async () => {
  const { slack, connected, restart, texts, place, kept, link } = await home();
  await connected();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(() => log.mockRestore());
  const first = slack.write('one');
  await until(() => expect(first.reactions).toEqual(['eyes']));
  slack.send({ ...first, channel: STAND_IN_CHAT, channel_type: 'im' });
  slack.cut_the_line();
  for (const text of ['two', 'three', 'four']) slack.write(text);
  await until(() => expect(texts()).toEqual(['one', 'two', 'three', 'four']));

  // Each break is logged one time, without the address that Slack gave for the line.
  expect(log).not.toHaveBeenCalled();
  slack.line_address = 'wss://[ticket-invented';
  slack.ask_for_a_new_line();
  const opened = () => slack.calls.filter((name) => name === 'apps.connections.open').length;
  const before = opened();
  await until(() => expect(opened()).toBeGreaterThan(before + 2));
  expect(log.mock.calls).toEqual([
    [expect.stringMatching(/^The connection to Slack failed: .*\[removed\]$/)],
  ]);
  slack.line_address = null;
  await until(() => expect(slack.lines).toBe(3));
  slack.silent = true;
  slack.write('on a silent line');
  const down = slack.lines;
  await until(() => expect(slack.lines).toBeGreaterThan(down));
  kept.now += 61;
  expect(place.state()).toMatchObject({ state: 'no_connection', since: kept.now - 61 });
  slack.silent = false;
  slack.cut_the_line();
  await until(() => expect(texts().at(-1)).toBe('on a silent line'));
  await until(() => expect(place.state().state).toBe('connected'));

  await restart(() => {
    slack.write('home off 1');
    slack.write('home off 2');
  });
  await until(() => expect(last(slack).reactions).toEqual(['eyes']));
  expect(texts().slice(5)).toEqual(['home off 1', 'home off 2']);
  await until(() => expect(link().settled).toBe(last(slack).ts));
});

// Risk: a later message hides an earlier one that the home could not save.
test('a message that was not saved holds back the later ones, and a refusal is said', async () => {
  const { slack, connected, take, texts, link } = await home();
  await connected();
  const before = link().settled;
  take.mockRejectedValueOnce(new Error('the gate is closed'));
  take.mockRejectedValueOnce(new Error('the gate is closed'));
  slack.write('first');
  slack.write('second');
  await until(() => expect(take).toHaveBeenCalledTimes(1));
  expect(link().settled).toBe(before);
  await until(() => expect(last(slack).reactions).toEqual(['eyes']));
  expect(texts()).toEqual(['first', 'second']);

  take.mockResolvedValueOnce('refused');
  const refused = slack.write('during a reset');
  await until(() =>
    expect(slack.posted()).toEqual(['This message did not reach The Boss. Send it again.']),
  );
  await until(() => expect(link().settled).toBe(refused.ts));
  expect(refused.reactions).toEqual([]);
});

// Risk: after a restore, The Boss gets days of old orders again.
test('nothing from before a restore is taken, live or read back', async () => {
  const { slack, connected, restart, place, texts } = await home();
  await connected();
  await place.close();
  const old = slack.write('before the restore');
  await restart(() => {}, Number(old.ts));
  await until(() => expect(slack.lines).toBe(2));
  slack.send({ ...old, channel: STAND_IN_CHAT, channel_type: 'im' });
  slack.write('after the restore');
  await until(() => expect(last(slack).reactions).toEqual(['eyes']));
  expect(texts()).toEqual(['after the restore']);
});

// Risk: an answer is there two times or has a hole after a break, a stop, or a wait that Slack asks for.
test('each answer is posted one time and whole, whatever happens to the post', async () => {
  const world = await home();
  const { slack, connected, restart } = world;
  await connected();
  slack.fail_next('chat.postMessage', { too_many_for_seconds: 0.05 }, 'cut_after');
  await world.place.post('m1', 'one', []);
  slack.fail_next('chat.postMessage', 'cut_before', { error: 'internal_error' });
  world.write.mockImplementationOnce(() => {
    throw new Error('the database is busy');
  });
  await world.place.post('m2', 'two', []);
  expect(slack.posted()).toEqual(['one', 'two']);

  const pieces = ['x', 'y', 'z'].map((letter) => letter.repeat(12_000));
  slack.fail_next('chat.postMessage', 'cut_after', { too_many_for_seconds: 60 });
  const stopped = expect(world.place.post('m3', pieces.join(''), [])).rejects.toThrow();
  // The home stops while it waits with the second part.
  await until(() => {
    expect(slack.posted()).toHaveLength(3);
    expect(slack.calls.slice(-2)).toEqual(['conversations.history', 'chat.postMessage']);
  });
  await restart();
  await stopped;
  expect(slack.posted().slice(2)).toEqual([pieces[0]]);
  await world.place.post('m3', pieces.join(''), []);
  // The home stopped before the shared part saved that the answer is there.
  await restart();
  await world.place.post('m3', pieces.join(''), []);
  expect(slack.posted().slice(2)).toEqual(pieces);

  // Slack refuses one text. The User gets a line, one time, and the next answer goes on.
  slack.fail_next('chat.postMessage', { error: 'msg_blocks_too_long' });
  await world.place.post('m4', 'refused', []);
  await world.place.post('m4', 'refused', []);
  await world.place.post('m5', 'next', []);
  expect(slack.posted().slice(5)).toEqual([
    'I could not post this here. [Open Regular Staff](https://home.example/).',
    'next',
  ]);
});

// Risk: an answer of The Boss goes to another workspace, or a dead key is tried for ever.
test('a changed key connects again, and one for another workspace or bot stops', async () => {
  const { slack, connected, place, saved_keys, kept } = await home();
  await connected();
  const reason = () => {
    const state = place.state();
    return state.state === 'connect_again' ? state.reason : state.state;
  };
  const save = (bot_token: string) =>
    saved_keys.set(SLACK_KEY, { kind: 'fields', fields: { ...STAND_IN_TOKENS, bot_token } });

  slack.tokens.bot_token = 'xoxb-second';
  const posting = place.post('m1', 'waits for a good key', []);
  await until(() => expect(reason()).toBe('key_refused'));
  const calls = slack.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(slack.calls).toHaveLength(calls);

  slack.team.id = 'T_OTHER';
  save('xoxb-second');
  await until(() => expect(reason()).toBe('other_workspace'));
  expect(slack.posted()).toEqual([]);

  // A person or an agent can remove the key on another screen, or save it in another form.
  saved_keys.set(SLACK_KEY, { kind: 'bearer', token: 'xoxb-second' });
  expect(reason()).toBe('key_needs_value');
  slack.team.id = 'T_EXAMPLE';
  save('xoxb-second');
  await posting;
  expect(slack.posted()).toEqual(['waits for a good key']);
  await until(() => expect(reason()).toBe('connected'));

  slack.fail_next('chat.postMessage', { too_many_for_seconds: 60 });
  const posts = () => slack.calls.filter((method) => method === 'chat.postMessage').length;
  const before = posts();
  const ended = expect(place.post('m2', 'for the old link', [])).rejects.toThrow('disconnected');
  await until(() => expect(posts()).toBe(before + 1));
  // The line is renewed while the answer waits.
  const { lines } = slack;
  slack.ask_for_a_new_line();
  await until(() => expect(slack.lines).toBe(lines + 1));
  place.disconnect();
  await ended;
  expect(slack.posted()).toEqual(['waits for a good key']);
  expect(kept.text).toBeNull();
});

// Risk: The Boss reads the code and links another person, or an error shows a token.
test('only the User can use the three requests of Settings', async () => {
  const { place, open, database } = await home();
  open();
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' });
  config.trusted_ingress_provider = 'tailscale';
  config.trusted_ingress_allowed_login = 'owner@example.test';
  config.trusted_ingress_canonical_origin = 'https://panels.example';
  installMiddleware(app, config);
  registerArea(
    app,
    { prefix: '/api', routes: slack_routes(place) },
    { database, config, clock: buildClock(config) },
  );
  cleanups.push(() => app.close());
  const ask = (
    method: 'GET' | 'POST' | 'DELETE',
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    app.inject({
      method,
      url: '/api/boss-chat/slack',
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
  const user = { 'tailscale-user-login': 'owner@example.test' };
  database.write((tx) => {
    tx.run(
      'INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,identity_environment_variables,access,created_at) VALUES(?,?,?,?,?,?,?)',
      ['c_chief', 'codex', 'model', '/invented', '[]', 'full', 1],
    );
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','c_chief') ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id",
    );
  });
  const boss = launch_headers(database, 'c_chief');

  const connecting = await ask('POST', user, STAND_IN_TOKENS);
  expect(connecting.json()).toMatchObject({ state: 'waiting_for_code' });
  for (const method of ['GET', 'POST', 'DELETE'] as const) {
    const refused = await ask(method, boss, method === 'POST' ? STAND_IN_TOKENS : undefined);
    expect(refused.json().error.code, method).toBe('agent_forbidden');
  }
  expect((await ask('GET', user)).json().code).toBe(connecting.json().code);
  const wrong = await ask('POST', user, {
    bot_token: ['xoxb-invented'],
    app_token: 'xapp-invented',
  });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.body).not.toContain('invented');
  expect((await ask('POST', user, { ...STAND_IN_TOKENS, app_token: 'xapp-other' })).json()).toEqual(
    {
      error: {
        code: 'validation',
        message: 'Slack refused this token.',
        detail: { field: 'app_token' },
      },
    },
  );
  expect((await ask('DELETE', user)).json()).toEqual({ state: 'not_connected' });
});

// Risk: The Boss or the User reads markup in place of words, or a link that opens nothing.
test('a text keeps its words between Slack and the home', () => {
  expect(
    plain_text(
      'a &lt;b&gt; &amp;amp; <https://a.example|https://a.example> <https://b.example|the plan> <http://c.example|c.example> <#C1|general> <!here> <@U1>',
    ),
  ).toBe(
    'a <b> &amp; https://a.example [the plan](https://b.example) http://c.example #general @here @U1',
  );
  const answer = 'See [plan](/files/a.html).\n\n```regular-staff-chart\n{"kind":"bar"}\n```\nEnd';
  const chart = 'There is a chart in Regular Staff.';
  expect(answer_parts(answer, 'https://home.example', 12_000)).toEqual([
    `See [plan](https://home.example/files/a.html).\n\n${chart}\nEnd`,
  ]);
  expect(answer_parts('[a](//[)', 'https://home.example', 12_000)).toEqual([
    '[a](https://home.example//[)',
  ]);
  expect(answer_parts(answer, null, 12_000)).toEqual([`See plan.\n\n${chart}\nEnd`]);
  const long = `${'a'.repeat(7000)}\n\n${'b'.repeat(7000)}${'😀'.repeat(9000)}`;
  const parts = answer_parts(long, null, 12_000);
  expect(parts.join('')).toBe(long);
  expect(parts[0]).toBe(`${'a'.repeat(7000)}\n\n`);
  expect(parts.every((part) => part.length <= 12_000 && part.isWellFormed())).toBe(true);
});
