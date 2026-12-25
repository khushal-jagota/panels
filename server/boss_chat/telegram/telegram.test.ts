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
import type { Place } from '../place.ts';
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
}));

type Take = Parameters<Place['open']>[0]['take'];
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
  const take = vi.fn<Take>(async ({ id, text }) => {
    if (!taken.has(id)) taken.set(id, text);
    return 'taken';
  });
  const world = {
    telegram,
    kept,
    database,
    saved_keys,
    take,
    place: place(),
    texts: () => [...taken.values()],
    open: (not_before: number | null = null) => world.place.open({ take, not_before }),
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
  expect(telegram.posted()[0]).toMatch(/^I did not take this message/);
  expect(telegram.eyes).toEqual([first.message_id, forwarded.message_id]);
  await world.place.post('m1', 'See [the plan](/files/plan.html).');
  expect(telegram.posts[1]).toEqual({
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
  await world.place.post('m1', 'one');
  expect(telegram.posted()).toEqual(['one']);

  // A text can be there two times after an unknown result, but it is never missing.
  telegram.fail_next('sendRichMessage', 'cut_after');
  await world.place.post('m1b', 'again');
  expect(telegram.posted()).toEqual(['one', 'again', 'again']);
  telegram.posts.length = 1;

  const long = 'x'.repeat(5000);
  telegram.fail_next('sendRichMessage', { status: 400 });
  await world.place.post('m2', long);
  expect(telegram.posts.slice(1).every(({ formatted }) => !formatted)).toBe(true);
  expect(telegram.posted().slice(1).join('')).toBe(long);

  const waits = async (end: () => unknown) => {
    const before = telegram.calls.length;
    telegram.fail_next('sendRichMessage', { too_many_for_seconds: 60 });
    const ended = expect(world.place.post('m3', 'waits')).rejects.toThrow();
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
  const config = loadConfig(undefined, { PLAN_TEST_MODE: '1' });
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
  await place.post('m1', 'goes out with the renewed key');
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
