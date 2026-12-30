import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { BoxSeller } from '../contracts.ts';
import { BoxRefusal } from '../contracts.ts';
import { LARGEST_MESSAGE_BYTES } from '../../../machine_link/configuration.ts';
import { fly_boxes } from './index.ts';
import { FlyStandIn } from './testing/stand_in.ts';

const now = () => Math.floor(Date.now() / 1000);
let fly: FlyStandIn;
let seller: BoxSeller;
let folder: string;
let key: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'fly-boxes-'));
  fly = new FlyStandIn();
  key = 'login';
  fly.logins.set(key, now() + 3600);
  seller = fly_boxes({ address: await fly.start(), use: (request) => request(key) });
});
afterEach(async () => {
  await fly.stop();
  rmSync(folder, { recursive: true, force: true });
});
const refused = async (work: Promise<unknown>): Promise<BoxRefusal> => {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(BoxRefusal);
  return error as BoxRefusal;
};

test('two tries at the same time make one box, and each box is listed and removed', async () => {
  await Promise.all([seller.make('a'), seller.make('a')]);
  for (const name of ['b', 'c']) await seller.make(name);
  await seller.make('c');
  expect(await seller.list()).toEqual(['a', 'b', 'c']);
  await seller.remove('b');
  await seller.remove('b');
  expect(await seller.list()).toEqual(['a', 'c']);
});

test('a refusal says what the person can do, by its code, and an ended login, a box that is gone and a Fly that is away differ', async () => {
  const kinds: Array<[number, unknown, string]> = [
    [402, { code: 'free_plan_limit', error: 'free_plan_limit', detail: 'full' }, 'plan_full'],
    [402, { code: 'card_declined', error: 'card_declined', detail: 'No card.' }, 'payment'],
    [429, { error: { code: 'org_limit_exceeded', message: 'Maximum' } }, 'plan_full'],
    [429, { error: 'rate_limited', message: 'Slow down' }, 'busy'],
    [409, { error: 'x', code: 'name_being_deleted' }, 'busy'],
    [403, { error: 'not allowed' }, 'other'],
    // Fly also reports a failure inside an answer with status 200.
    [200, [{ type: 'a' }, { type: 'error', error: { code: 'org_limit_exceeded' } }], 'plan_full'],
  ];
  for (const [status, body, kind] of kinds) {
    fly.refusals.set('POST /sprites', { status, body, headers: { 'Retry-After': '7' } });
    expect((await refused(seller.make('a'))).kind).toBe(kind);
  }
  fly.refusals.set('POST /sprites', { status: 429, body: {}, headers: { 'Retry-After': '7' } });
  expect((await refused(seller.make('a'))).retry_after_seconds).toBe(7);
  fly.refusals.clear();
  fly.new_boxes_on = 'sprites_1';
  expect((await refused(seller.make('a'))).message).toContain('Turn on Sprites 2');
  expect(fly.boxes.size).toBe(0);

  fly.new_boxes_on = 'sprites_2';
  await seller.make('a');
  for (const work of [() => seller.run('b', 'true'), () => seller.connect('b')])
    expect((await refused(work())).kind).toBe('gone');
  // The box exists. Only its link program does not.
  expect((await refused(seller.connect('a'))).kind).toBe('other');
  await seller.start_link('a', { command: ['panels', 'link'], port: 7000 });
  fly.link_cuts = true;
  expect((await refused(seller.connect('a'))).message).toContain('link program does not answer');
  // Fly still knows a box for some seconds after it is deleted.
  await seller.make('c');
  fly.boxes.get('c')!.status = 'deleting';
  expect((await refused(seller.run('c', 'true'))).kind).toBe('gone');
  // Only a 404 for the box says that it is gone. An answer that nobody can read does not.
  const kind_of = (work: Promise<unknown>) =>
    work.then(
      () => 'success',
      (error: BoxRefusal) => error.kind,
    );
  const deletion = 'DELETE /sprites/a';
  fly.refusals.set(deletion, { status: 429, body: {} });
  for (const body of ['{"name":"a","sta', '', 'null', '[]', '"a"']) {
    fly.refusals.set('GET /sprites/a', { status: 200, body: Buffer.from(body) });
    for (const work of [() => seller.connect('a'), () => seller.remove('a')])
      expect.soft(await kind_of(work()), body).toBe('busy');
  }
  fly.refusals.set('GET /sprites/a', { status: 404, body: { error: 'sprite not found' } });
  expect((await refused(seller.connect('a'))).kind).toBe('gone');
  await seller.remove('a');
  fly.refusals.delete('GET /sprites/a');
  // The box is still there after a deletion that nobody can read.
  fly.refusals.set(deletion, { status: 200, body: Buffer.from('{"type":"err') });
  expect.soft(await kind_of(seller.remove('a'))).toBe('busy');
  fly.refusals.clear();
  key = 'old login';
  for (const work of [
    () => seller.run('a', 'true'),
    () => seller.connect('a'),
    () => seller.remove('a'),
  ])
    expect((await refused(work())).kind).toBe('login_ended');
  await fly.stop();
  expect((await refused(seller.run('a', 'true'))).kind).toBe('busy');
});

test('a script of any size runs and gives its exit code and its output', async () => {
  await seller.make('a');
  const padding = `# ${'x'.repeat(300_000)}\n`;
  const script = `${padding}cat; printf 'höme'; echo bad >&2; exit 7`;
  expect(await seller.run('a', script)).toEqual({ exit_code: 7, stdout: 'höme', stderr: 'bad\n' });
});

test('a large file goes in pieces, and a file that breaks off is not there', async () => {
  await seller.make('a');
  const path = join(folder, "a person's folder", 'package');
  const block = randomBytes(1024 * 1024);
  const blocks = Array.from({ length: 40 }, () => block);
  await seller.write('a', path, Readable.from(blocks));
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  expect(hash(readFileSync(path))).toBe(hash(Buffer.concat(blocks)));
  expect(Math.max(...fly.exec_bytes)).toBeLessThan(10 * 1024 * 1024);
  async function* broken() {
    yield block;
    throw new Error('the source broke');
  }
  await expect(seller.write('a', `${path}-2`, Readable.from(broken()))).rejects.toThrow('broke');
  expect(readdirSync(join(folder, "a person's folder"))).toEqual(['package']);
});

test('a link carries its first bytes, stays beside a second one and says when it ends', async () => {
  // As long as the name of a real box.
  const name = `rs-12345678-${randomUUID()}`;
  await seller.make(name);
  await seller.start_link(name, { command: ['panels', 'link'], port: 7000 });
  await seller.start_link(name, { command: ['panels', 'link'], port: 7000 });
  expect(fly.boxes.get(name)!.link).toMatchObject({ command: ['panels', 'link'], starts: 2 });
  const links = [await seller.connect(name), await seller.connect(name)];
  for (const { stream, ends_at } of links) {
    // The login ends in one hour, and the link cannot live longer.
    expect(Math.abs(ends_at - fly.logins.get(key)!)).toBeLessThan(5);
    let text = '';
    stream.on('data', (data) => (text += String(data)));
    stream.write('hello');
    await expect.poll(() => text).toBe('ready hello');
    stream.write('x'.repeat(LARGEST_MESSAGE_BYTES));
    await expect.poll(() => text.length).toBe('ready hello'.length + LARGEST_MESSAGE_BYTES);
  }
  // The box sends each message back as one message.
  const [too_large, other] = links.map(({ stream }) => stream);
  const ended = once(too_large!, 'error');
  too_large!.write('x'.repeat(3 * LARGEST_MESSAGE_BYTES));
  expect(String((await ended)[0])).toContain('Max payload size exceeded');
  const answer = once(other!, 'data');
  other!.write('still here');
  expect(String((await answer)[0])).toBe('still here');
  other!.destroy();
});
