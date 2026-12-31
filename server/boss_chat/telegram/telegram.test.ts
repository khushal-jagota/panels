import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { registerArea } from '../../core/authority/register.ts';
import { buildClock } from '../../core/clock.ts';
import { loadConfig } from '../../core/config.ts';
import { installCompatibility } from '../../core/http/compatibility.ts';
import { installMiddleware } from '../../core/http/middleware.ts';
import { launch_headers } from '../../testing/launch_identity.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import { one } from '../content.ts';
import { FileNotLoaded, type CardForm, type Place, type PlaceFile } from '../place.ts';
import { TELEGRAM_KEY } from './configuration.ts';
import { TelegramPlace, telegram_routes } from './index.ts';
import {
  STAND_IN_ACCOUNT,
  STAND_IN_TOKEN,
  start_telegram_stand_in,
} from './testing/telegram_stand_in.ts';

vi.mock('./configuration.ts', async (original) => ({
  ...(await original<typeof import('./configuration.ts')>()),
  FIRST_WAIT_MS: 20,
  LONGEST_WAIT_MS: 60,
  ALBUM_MS: 20,
}));

type Opening = Parameters<Place['open']>[0];
const CONNECTED = 'Connected. Write to me here.';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const until = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 5 });

/** A home with invented data. `taken` stands for the messages that the shared part saved. */
async function home() {
  const telegram = await start_telegram_stand_in();
  const root = mkdtempSync(join(tmpdir(), 'boss-telegram-'));
  const database = fixture();
  const saved_keys = saved_keys_at(database, join(root, 'db.sqlite'));
  const kept = { text: null as string | null, now: Math.floor(Date.now() / 1000) };
  const place = () =>
    new TelegramPlace({
      saved: { read: () => kept.text, write: (value) => void (kept.text = value) },
      saved_keys,
      now: () => kept.now,
      home_address: 'https://home.example',
      telegram_address: telegram.address,
    });
  const taken = new Map<string, string>();
  const take = vi.fn<Opening['take']>(async ({ id, text }) => {
    if (!taken.has(id)) taken.set(id, text);
    return 'taken';
  });
  const press = vi.fn<Opening['press']>(async () => 'done');
  const command = vi.fn<Opening['command']>(async () => null);
  const world = {
    telegram,
    kept,
    database,
    saved_keys,
    take,
    press,
    command,
    place: place(),
    texts: () => [...taken.values()],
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
      const state = await world.place.connect(STAND_IN_TOKEN);
      if (state.state !== 'waiting_for_code') throw new Error('no code');
      return state.open_telegram;
    },
    async connected() {
      world.open();
      telegram.press_start(await world.connect());
      await until(() => expect(telegram.posted()).toEqual([CONNECTED]));
      await until(() => expect(world.place.state().state).toBe('connected'));
      telegram.posts.length = 0;
    },
  };
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => telegram.close(),
    () => world.place.close(),
  );
  return world;
}

// Risk: a message or an answer gets lost between the User and The Boss, also around a restart.
test('the User presses Start, writes, and reads the answer, also after a restart', async () => {
  const world = await home();
  const { telegram, connected, restart, texts } = world;
  await connected();
  expect(world.place.state()).toEqual({ state: 'connected', bot_name: 'example_boss_bot' });
  const first = telegram.write('What waits for me today?');
  const forwarded = telegram.write('Pay this today.', { forward_origin: { type: 'user' } });
  telegram.write('/start');
  telegram.write(undefined);
  await until(() => expect(telegram.posted()).toHaveLength(1));
  expect(telegram.posted()[0]).toMatch(/no text and no file/);
  expect(telegram.eyes).toEqual([first.message_id, forwarded.message_id]);
  await world.place.post('m1', 'See [the plan](/files/plan.html).', []);
  expect(telegram.posts[1]).toMatchObject({
    chat_id: STAND_IN_ACCOUNT,
    text: 'See [the plan](https://home.example/files/plan.html).',
    formatted: true,
  });

  await restart(() => telegram.write('And tomorrow?'));
  await until(() => expect(telegram.eyes).toHaveLength(3));
  expect(texts()).toEqual([
    'What waits for me today?',
    'Forwarded:\n\nPay this today.',
    'And tomorrow?',
  ]);
});

const read = async (files: readonly PlaceFile[] = []) =>
  Promise.all(
    files.map(async ({ load }) => {
      const parts: Uint8Array[] = [];
      for await (const part of (await load()).bytes) parts.push(part);
      return Buffer.concat(parts).toString();
    }),
  );

// Risk: The Boss does not get a file or a change, or an album comes as many messages.
test('files, albums and changes reach The Boss, and a file that is too large is said', async () => {
  const { telegram, take, connected } = await home();
  await connected();
  const got: string[] = [];
  take.mockImplementation(async ({ text, files, edit_of }) => {
    try {
      got.push([edit_of ? 'edit' : '', text, ...(await read(files))].filter(Boolean).join(' | '));
      return 'taken';
    } catch (error) {
      return { not_taken: error instanceof FileNotLoaded ? error.message : String(error) };
    }
  });
  const document = (letter: string, marks = {}) =>
    telegram.file(`${letter}.txt`, Buffer.from(letter), marks);
  telegram.write(undefined, { caption: 'the plan', document: document('A') });
  telegram.write(undefined, { voice: document('V', { mime_type: 'audio/ogg' }) });
  await until(() => expect(got).toEqual(['the plan | A', 'V']));
  expect(take.mock.lastCall![0].files![0]!.voice).toBe('audio/ogg');
  const picture = (letter: string) => [document('small'), document(letter)];
  telegram.write(undefined, { caption: 'both', media_group_id: 'g', photo: picture('B') });
  const last = telegram.write(undefined, { media_group_id: 'g', photo: picture('C') });
  await until(() => expect(got.at(-1)).toBe('both | B | C'));

  const written = telegram.write('Buy two');
  await until(() => expect(got.at(-1)).toBe('Buy two'));
  telegram.change(written, 'Buy three');
  await until(() => expect(got.at(-1)).toBe('edit | Buy three'));
  expect(take.mock.lastCall![0].edit_of).toMatch(new RegExp(`:${written.message_id}$`));

  telegram.write('see', { document: document('D', { file_size: 21 * 1024 * 1024 }) });
  await until(() => expect(telegram.posted().at(-1)).toMatch(/“D.txt” is larger than 20 MB/));
  expect(telegram.eyes).toHaveLength(4);
  expect(telegram.eyes).not.toContain(last.message_id);
});

const field = (id: string, more: Partial<CardForm['fields'][number]>) => ({
  ...{ id, label: `Question ${id}`, choices: [], several: false, words: true, files: true },
  ...{ optional: false, ...more },
});
const FORM: CardForm = {
  title: 'Your answer',
  submit: 'Send',
  fields: [
    field('a', {
      several: true,
      choices: ['Red', 'Blue'].map((label, at) => ({ id: `o${at}`, label })),
    }),
    field('b', {}),
    field('c', { optional: true, initial: 'Name' }),
  ],
};

// Risk: the User cannot decide in Telegram: a card without its end or buttons, a form that a
// restart breaks, or a command that goes to The Boss as words.
test('a card with files, its form, its result and the commands work in Telegram', async () => {
  const world = await home();
  const { telegram, press, command, connected, restart } = world;
  await connected();
  const text = `${'long '.repeat(8000)}end of the plan`;
  const file = (name: string): PlaceFile => ({
    name,
    load: async () => ({ byte_count: 1, bytes: one(Buffer.from('x')) }),
  });
  const buttons = [
    { id: 'conv_0123456789abcdef0123456789abcdef', label: 'Approve', look: 'yes' as const },
    { id: 'form', label: 'Answer' },
  ];
  const handle = await world.place.show({
    ...{ id: 'c123456789ab', text, files: [file('plan.png'), file('plan.pdf')], buttons },
    link: { label: 'Open', url: 'https://home.example/x' },
  });
  expect(telegram.posts.slice(0, 2).map((post) => post.file!.as)).toEqual(['photo', 'document']);
  const card = telegram.posts.at(-1)!;
  expect(telegram.posted().join('')).toBe(text);
  expect(telegram.buttons(card)).toEqual(['Approve', 'Answer', 'Open']);

  telegram.press(card, 'Approve', 9009);
  press.mockResolvedValueOnce({ notice: 'This is settled already.' });
  telegram.press(card, 'Approve');
  await until(() => expect(telegram.notices).toEqual(['This is settled already.']));
  expect(press.mock.calls).toEqual([
    [{ card_id: 'c123456789ab', button_id: buttons[0]!.id, values: null }],
  ]);

  press.mockResolvedValueOnce({ form: FORM });
  telegram.press(card, 'Answer');
  await until(() => expect(telegram.buttons(telegram.card('Question a'))).toContain('☐ Red'));
  telegram.press(telegram.card('Question a'), '☐ Blue');
  await until(() => expect(telegram.buttons(telegram.card('Question a'))).toContain('☑ Blue'));
  await restart();
  telegram.press(telegram.card('Question a'), 'Done');
  await until(() =>
    expect(telegram.card('Question b').reply_markup).toEqual({ force_reply: true }),
  );
  const { message_id } = telegram.card('Question b');
  const reply_to_message = { message_id };
  telegram.fail_next('sendMessage', 'cut_before');
  const reply = telegram.write('first words', { reply_to_message });
  await until(() => expect(telegram.buttons(telegram.card('Question c'))).toContain('Keep'));
  // An answer can be a key, so no saved text shows it and The Boss gets no later form of it.
  expect(world.kept.text).not.toContain('first words');
  const said = (line: string) => telegram.posted().filter((text) => text.startsWith(line)).length;
  telegram.fail_next('sendMessage', 'no_answer');
  telegram.change(reply, 'changed words');
  await until(() => expect(said('I use the new answer.')).toBe(1));
  await restart();
  telegram.write('my words', { reply_to_message });
  await until(() => expect(said('I use the new answer.')).toBe(2));
  telegram.press(telegram.card('Question c'), 'Keep');
  await until(() => expect(press).toHaveBeenCalledTimes(3));
  expect(said('I use the new answer.')).toBe(2);
  expect(press.mock.lastCall![0]).toEqual({
    ...{ card_id: 'c123456789ab', button_id: 'form' },
    values: {
      a: { chosen: ['o1'], words: '', files: [] },
      b: { chosen: [], words: 'my words', files: [] },
      c: { chosen: [], words: 'Name', files: [] },
    },
  });
  telegram.change(reply, 'late words');
  telegram.write('late words', { reply_to_message });
  await until(() => expect(said('I do not wait for this answer any more.')).toBe(2));

  // Telegram posted this question, but the home does not know it.
  press.mockResolvedValueOnce({ form: { ...FORM, fields: [field('d', {})] } });
  telegram.fail_next('sendMessage', 'cut_after');
  telegram.press(card, 'Answer');
  await until(() => expect(said('Reply to this question')).toBe(2));
  const lost = telegram.card('Question d');
  telegram.write('found words', { reply_to_message: { message_id: lost.message_id } });
  await until(() => expect(press).toHaveBeenCalledTimes(5));
  expect(press.mock.lastCall![0].values).toEqual({
    d: { chosen: [], words: 'found words', files: [] },
  });
  expect(said('I do not wait for this answer any more.')).toBe(2);
  expect(world.texts()).toEqual([]);

  await world.place.change(handle!, 'You answered: Blue', []);
  expect(card.text).toMatch(/end of the plan\n\n---\n\nYou answered: Blue$/);
  expect(telegram.buttons(card)).toEqual([]);

  expect(telegram.commands.map((one) => one.command)).toContain('stop');
  command.mockResolvedValueOnce({ notice: 'Stopped.' });
  telegram.fail_next('sendRichMessage', 'no_answer');
  telegram.write('/stop');
  await until(() => expect(telegram.posted().at(-1)).toBe('Stopped.'));
  await restart();
  telegram.write('/compact');
  await until(() => expect(world.texts()).toEqual(['/compact']));
  expect(command.mock.calls.map(([{ name }]) => name)).toEqual(['stop', 'compact']);
});

// Risk: a stranger who finds the bot becomes the person whose words The Boss follows.
test('only the newest Start link in a private chat links an account, and only that account is heard', async () => {
  const { telegram, connect, open, kept, take, place, saved_keys } = await home();
  const stranger = { from: { id: 9009 } };
  const group = { chat: { id: -5, type: 'group' } };
  open();
  const old_link = await connect();
  const late_link = await connect();
  telegram.press_start(old_link);
  telegram.press_start(late_link, group);
  telegram.write('/start', stranger);
  await until(() => expect(telegram.waiting).toEqual([]));
  expect(place.state().state).toBe('waiting_for_code');
  kept.now += 15 * 60;
  telegram.press_start(late_link);
  // The open request brings it, and `state` would end the code itself.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(telegram.posted()).toEqual([]);
  expect(place.state()).toEqual({ state: 'not_connected' });
  expect(saved_keys.get(TELEGRAM_KEY)).toBeNull();

  const link = await connect();
  telegram.press_start(link);
  await until(() => expect(telegram.posted()).toEqual([CONNECTED]));
  telegram.press_start(link, stranger);
  telegram.write('from a stranger', stranger);
  telegram.write('from a group', group);
  const own = telegram.write('from the User');
  await until(() => expect(telegram.eyes).toEqual([own.message_id]));
  expect(take.mock.calls.map(([{ text }]) => text)).toEqual(['from the User']);
  expect(telegram.posted()).toEqual([CONNECTED]);
});

// Risk: an answer has a hole, or a waiting answer holds up a pause of the home or outlives the link.
test('an answer arrives whole after each fault, and a close or a disconnect ends its wait', async () => {
  const world = await home();
  const { telegram, connected, restart } = world;
  await connected();
  telegram.fail_next('sendRichMessage', { too_many_for_seconds: 0.05 }, 'cut_before', {
    status: 502,
  });
  await world.place.post('m1', 'one', []);
  expect(telegram.posted()).toEqual(['one']);

  // A text can be there two times after an unknown result, but it is never missing.
  telegram.fail_next('sendRichMessage', 'cut_after');
  await world.place.post('m1b', 'again', []);
  expect(telegram.posted()).toEqual(['one', 'again', 'again']);
  telegram.posts.length = 1;

  const long = 'x'.repeat(5000);
  telegram.fail_next('sendRichMessage', { status: 400 });
  await world.place.post('m2', long, []);
  expect(telegram.posts.slice(1).every(({ formatted }) => !formatted)).toBe(true);
  expect(telegram.posted().slice(1).join('')).toBe(long);

  const waits = async (end: () => unknown) => {
    const before = telegram.calls.length;
    telegram.fail_next('sendRichMessage', { too_many_for_seconds: 60 });
    const ended = expect(world.place.post('m3', 'waits', [])).rejects.toThrow();
    await until(() => expect(telegram.calls.slice(before)).toContain('sendRichMessage'));
    await end();
    await ended;
  };
  await waits(restart);
  await waits(() => world.place.disconnect());
  expect(telegram.posted()).not.toContain('waits');
  expect(world.kept.text).toBeNull();
  expect(world.saved_keys.get(TELEGRAM_KEY)).toBeNull();
});

// Risk: a message that the home did not save is confirmed and gone, or old orders come back.
test('a message that was not saved comes again, a refusal is said, and a restore takes nothing old', async () => {
  const { telegram, connected, restart, take, texts } = await home();
  await connected();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(() => log.mockRestore());
  take.mockRejectedValueOnce(new Error('the database is busy'));
  telegram.write('first');
  telegram.write('second');
  await until(() => expect(telegram.eyes).toHaveLength(2));
  expect(texts()).toEqual(['first', 'second']);
  take.mockResolvedValueOnce('refused');
  telegram.write('third');
  await until(() =>
    expect(telegram.posted()).toEqual(['This message did not reach The Boss. Send it again.']),
  );
  expect(telegram.eyes).toHaveLength(2);

  const now = Math.floor(Date.now() / 1000);
  await restart(() => {
    telegram.write('before the restore', { date: now });
    telegram.write('after the restore', { date: now + 1 });
  }, now);
  await until(() => expect(telegram.eyes).toHaveLength(3));
  expect(texts()).toEqual(['first', 'second', 'after the restore']);
});

// Risk: The Boss reads the code and links another person, or an error or a log shows the key.
test('only the User can use the Settings requests, a removed key is respected, and no error shows the key', async () => {
  const { place, connected, database, telegram, saved_keys, kept, take } = await home();
  await connected();
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' });
  config.trusted_ingress_provider = 'tailscale';
  config.trusted_ingress_allowed_login = 'owner@example.test';
  config.trusted_ingress_canonical_origin = 'https://panels.example';
  installMiddleware(app, config);
  registerArea(
    app,
    { prefix: '/api', routes: telegram_routes(place) },
    { database, config, clock: buildClock(config) },
  );
  cleanups.push(() => app.close());
  const ask = (method: 'GET' | 'POST' | 'DELETE', headers: Record<string, string>, body?: object) =>
    app.inject({ method, url: '/api/boss-chat/telegram', headers, ...(body && { payload: body }) });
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
  for (const method of ['GET', 'POST', 'DELETE'] as const) {
    const refused = await ask(method, boss, method === 'POST' ? { token: 'x' } : undefined);
    expect(refused.json().error.code, method).toBe('agent_forbidden');
  }
  for (const [token, message] of [
    ['4242', 'This is not the key of a bot. Copy the whole key from BotFather.'],
    ['4242:other_key', 'Telegram refused this key.'],
  ]) {
    const { error } = (await ask('POST', user, { token })).json();
    expect(error).toEqual({ code: 'validation', message, detail: { field: 'token' } });
  }
  // A wrong key leaves the working link alone.
  expect((await ask('GET', user)).json().state).toBe('connected');

  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(() => log.mockRestore());
  telegram.fail_next('getUpdates', 'cut_before', { status: 409 });
  telegram.write('ends the open request');
  await until(() => expect(log).toHaveBeenCalled());
  expect(JSON.stringify(log.mock.calls)).not.toContain('invented_key');
  telegram.token = '4242:renewed_key';
  await until(() =>
    expect(place.state()).toMatchObject({ state: 'connect_again', reason: 'key_refused' }),
  );
  saved_keys.set(TELEGRAM_KEY, { kind: 'bearer', token: telegram.token });
  await place.post('m1', 'goes out with the renewed key', []);
  expect((await ask('GET', user)).json().state).toBe('connected');

  // Another screen removes the key while a request with it is open.
  await until(() => expect(telegram.calls.at(-1)).toBe('getUpdates'));
  const renewed = { kind: 'bearer', token: telegram.token } as const;
  saved_keys.set(TELEGRAM_KEY, null);
  telegram.write('while the key is gone');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(take).toHaveBeenCalledTimes(1);
  expect(place.state()).toMatchObject({ state: 'connect_again', reason: 'key_needs_value' });
  saved_keys.set(TELEGRAM_KEY, renewed);
  await until(() => expect(take).toHaveBeenCalledTimes(2));
  expect((await ask('DELETE', user)).json()).toEqual({ state: 'not_connected' });
  expect(kept.text).toBeNull();
});
