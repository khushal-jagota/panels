import { spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  mkdirSync,
  truncateSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { fixture, fixture_path, create } from './ticket_fixture.ts';
import { createApp } from '../app.ts';
import type { Invocation } from '../cli/contracts.ts';
import { find_artifact } from '../cli/proposal_files.ts';
import { loadConfig } from '../core/config.ts';
import { mountStatic } from '../core/http/static.ts';
import { routes } from '../files/routes.ts';
import { ChatPreviews } from '../files/chat_previews.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { OneShotChildren } from '../lifecycle/owned_processes.ts';
// Agents write files directly, bypassing database revisions, so validators must come from the
// delivered bytes.
test('inline managed files retain byte validators and their owner boundary', async () => {
  const database = fixture(),
    ticket = create(database),
    db = fixture_path(database);
  const root = join(dirname(db), 'files', 'tickets', ticket.id),
    site = join(root, 'site');
  mkdirSync(site, { recursive: true });
  const document = join(site, 'index.html');
  writeFileSync(document, '<h1>One</h1>');
  writeFileSync(join(root, 'outside.html'), '<h1>Outside</h1>');
  symlinkSync(join(root, 'outside.html'), join(site, 'escape.html'));
  const foreign = join(dirname(db), 'foreign.html');
  writeFileSync(foreign, '<h1>Foreign</h1>');
  symlinkSync(foreign, join(site, 'foreign.html'));
  const config = loadConfig(undefined, { REGULAR_STAFF_DB_PATH: db, REGULAR_STAFF_TEST_MODE: '1' });
  const app = await createApp(config, { database, areas: [{ prefix: '', routes }] });
  try {
    const bytes = Buffer.from('0123456789abcdef'.repeat(4097));
    writeFileSync(join(root, 'boundary.txt'), bytes);
    const boundary = await app.inject({
      url: `/files/tickets/${ticket.id}/boundary.txt`,
      headers: { range: 'bytes=1-65536', 'accept-encoding': 'gzip' },
    });
    expect(boundary.statusCode).toBe(206);
    expect(boundary.headers['content-range']).toBe(`bytes 1-65536/${bytes.length}`);
    expect(boundary.headers['content-encoding']).toBeUndefined();
    expect(Number(boundary.headers['content-length'])).toBe(64 * 1024);
    expect(boundary.rawPayload.equals(bytes.subarray(1, 65537))).toBe(true);
    const url = `/files/tickets/${ticket.id}/site/index.html`;
    writeFileSync(
      join(site, 'offline.html'),
      '<link rel="stylesheet" href="http://localhost:80/files/tickets/' +
        ticket.id +
        '/site/page.css"><video src="film.mp4"></video><img src="lost.png">',
    );
    writeFileSync(join(site, 'page.css'), 'body{background:url(dot.png)}');
    writeFileSync(join(site, 'dot.png'), 'dot');
    writeFileSync(join(site, 'film.mp4'), '');
    truncateSync(join(site, 'film.mp4'), 60 * 1024 * 1024);
    const saved = await app.inject({
      url: url.replace('index.html', 'offline.html'),
      headers: { 'x-regular-staff-offline': '1' },
    });
    expect(saved.body).not.toContain('localhost');
    expect(saved.body).toContain(btoa('body{background:url(data:image/png;base64,ZG90)}'));
    expect(decodeURIComponent(String(saved.headers['x-regular-staff-offline']))).toBe(
      'Unavailable files: lost.png. Too large to include: film.mp4.',
    );
    expect(saved.headers['content-disposition']).toBe('attachment');
    const first = await app.inject({ url });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-disposition']).toBe('inline; filename="index.html"');
    expect(first.headers['x-content-type-options']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const head = await app.inject({ method: 'HEAD', url });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    for (const header of ['content-type', 'content-length', 'content-disposition', 'etag'])
      expect(head.headers[header]).toBe(first.headers[header]);
    const cached = await app.inject({
      url,
      headers: { 'if-none-match': String(first.headers.etag) },
    });
    expect(cached.statusCode).toBe(304);
    expect(cached.headers['content-disposition']).toBeUndefined();
    expect(cached.headers['x-content-type-options']).toBeUndefined();
    utimesSync(document, 1000, 1000);
    writeFileSync(document, '<h1>Two</h1>');
    utimesSync(document, 1000, 1000);
    const changed = await app.inject({
      url,
      headers: { 'if-none-match': String(first.headers.etag) },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.body).toBe('<h1>Two</h1>');
    expect(changed.headers.etag).not.toBe(first.headers.etag);
    // Two immediate same-size writes within one clock tick must never reuse a cached ETag.
    const rapid = join(site, 'rapid.txt');
    const rapidUrl = `/files/tickets/${ticket.id}/site/rapid.txt`;
    writeFileSync(rapid, 'aaaa');
    const rapidFirst = await app.inject({ url: rapidUrl });
    expect(rapidFirst.statusCode).toBe(200);
    expect(rapidFirst.body).toBe('aaaa');
    writeFileSync(rapid, 'bbbb');
    const rapidSecond = await app.inject({
      url: rapidUrl,
      headers: { 'if-none-match': String(rapidFirst.headers.etag) },
    });
    expect(rapidSecond.statusCode).toBe(200);
    expect(rapidSecond.body).toBe('bbbb');
    expect(rapidSecond.headers.etag).not.toBe(rapidFirst.headers.etag);
    // Above 2 MB the server does not hash the content. The size and the modified time stay the
    // same here, and an older date must not count as proof either.
    const large = join(site, 'large.html');
    const page = (letter: string) => Buffer.alloc(2 * 1024 * 1024 + 1, letter);
    const ask = (headers = {}) => app.inject({ url: url.replace('index', 'large'), headers });
    writeFileSync(large, page('a'));
    utimesSync(large, 2000, 2000);
    const kept = { 'if-none-match': String((await ask()).headers.etag) };
    const unchanged = await ask(kept);
    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.rawPayload.length).toBe(0);
    writeFileSync(large, page('b'));
    utimesSync(large, 2000, 2000);
    for (const headers of [kept, { 'if-modified-since': new Date().toUTCString() }]) {
      const fresh = await ask(headers);
      expect(fresh.statusCode).toBe(200);
      expect(fresh.rawPayload.equals(page('b'))).toBe(true);
      expect(fresh.headers['x-regular-staff-file-bytes']).toBe(String(page('b').length));
    }
    unlinkSync(large);
    expect((await ask(kept)).statusCode).toBe(404);
    const escaped = await app.inject({
      url: `/files/tickets/${ticket.id}/site/escape.html`,
      headers: { 'x-regular-staff-artifact-root': url },
    });
    expect(escaped.statusCode).toBe(200);
    expect(escaped.body).toBe('<h1>Outside</h1>');
    const outsideOwner = await app.inject({
      url: `/files/tickets/${ticket.id}/site/foreign.html`,
    });
    expect(outsideOwner.statusCode).toBe(404);
    const unsafe = await app.inject({ url: `/files/tickets/${ticket.id}/site%252findex.html` });
    expect(unsafe.statusCode).toBe(404);
    // A proposal takes files only from its artifacts folder. A link inside the folder is fine.
    symlinkSync('index.html', join(site, 'inside.html'));
    const caller = {
      environment: { REGULAR_STAFF_TICKET_ARTIFACTS_DIR: site },
    } as unknown as Invocation;
    const find = (name: string) => find_artifact(caller, ticket.id, `artifacts/${name}`);
    expect(find('index.html')).toBe(document);
    expect(find('inside.html')).toBe(join(site, 'inside.html'));
    expect(find('escape.html')).toBeNull();
    expect(find('../outside.html')).toBeNull();
  } finally {
    await app.close();
  }
});

test('managed and static files revalidate the negotiated representation', async () => {
  const database = fixture();
  const ticket = create(database);
  const db = fixture_path(database);
  const root = join(dirname(db), 'files', 'tickets', ticket.id);
  mkdirSync(root, { recursive: true });
  const json = Buffer.from(JSON.stringify({ records: 'file contents '.repeat(8192) }));
  const archive = gzipSync(JSON.stringify({ data: randomBytes(4096).toString('base64') }));
  writeFileSync(join(root, 'report.json'), json);
  writeFileSync(join(root, 'report.json.gz'), archive);
  const config = loadConfig(undefined, { REGULAR_STAFF_DB_PATH: db, REGULAR_STAFF_TEST_MODE: '1' });
  const app = await createApp(config, {
    database,
    areas: [
      { prefix: '', routes },
      { prefix: '', routes: (scope) => mountStatic(scope, '/proof', root) },
    ],
  });
  try {
    const managed = `/files/tickets/${ticket.id}`;
    for (const prefix of [managed, '/proof']) {
      const url = `${prefix}/report.json`;
      const accepts = { 'accept-encoding': 'br, GZip;q=0.5' };
      const gzip = await app.inject({ url, headers: accepts });
      expect(gzip.statusCode).toBe(200);
      expect(gzip.headers['content-encoding']).toBe('gzip');
      expect(gzip.headers.vary).toBe('Accept-Encoding');
      expect(gunzipSync(gzip.rawPayload).equals(json)).toBe(true);

      const head = await app.inject({ method: 'HEAD', url, headers: accepts });
      expect(head.body).toBe('');
      expect(head.headers['content-encoding']).toBe('gzip');
      expect(head.headers['content-length']).toBeUndefined();
      expect(head.headers.etag).toBe(gzip.headers.etag);
      const cached = await app.inject({
        url,
        headers: { ...accepts, 'if-none-match': String(gzip.headers.etag) },
      });
      expect(cached.statusCode).toBe(304);
      expect(cached.headers.vary).toBe('Accept-Encoding');
      expect(cached.headers.etag).toBe(gzip.headers.etag);
      expect(cached.body).toBe('');

      const original = await app.inject({
        url,
        headers: {
          'accept-encoding': '*;q=1, gzip;q=0',
          'if-none-match': String(gzip.headers.etag),
        },
      });
      expect(original.statusCode).toBe(200);
      expect(original.headers['content-encoding']).toBeUndefined();
      expect(original.headers.etag).not.toBe(gzip.headers.etag);
      expect(original.headers.vary).toBe('Accept-Encoding');
      expect(original.rawPayload.equals(json)).toBe(true);
    }

    const precompressed = await app.inject({
      url: `${managed}/report.json.gz`,
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(precompressed.headers['content-type']).toBe('application/json');
    expect(precompressed.headers['content-encoding']).toBeUndefined();
    expect(precompressed.rawPayload.equals(archive)).toBe(true);
  } finally {
    await app.close();
  }
});

test('a chat preview stops its job when nobody waits for it', async () => {
  const database = fixture();
  const db = fixture_path(database);
  const chief = join(dirname(db), 'files', 'chief');
  mkdirSync(chief, { recursive: true });
  for (const name of ['a', 'b', 'c']) writeFileSync(join(chief, `${name}.png`), name);
  const children = new OneShotChildren();
  const started: ChildProcess[] = [];
  const slow = {
    signal: children.signal,
    spawn: (_command: string, _args: readonly string[], options: SpawnOptions) => {
      const child = children.spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)'],
        options,
      );
      started.push(child);
      return child;
    },
  } as unknown as OwnedOneShotChildren;
  const previews = new ChatPreviews(slow);
  const app = await createApp(
    loadConfig(undefined, { REGULAR_STAFF_DB_PATH: db, REGULAR_STAFF_TEST_MODE: '1' }),
    {
      database,
      areas: [{ prefix: '', routes }],
      chatPreviews: previews,
    },
  );
  try {
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const ask = (name: string) => {
      const leaving = new AbortController();
      const answer = fetch(`${base}/files/chat-previews/chief/${name}.png`, {
        signal: leaving.signal,
      });
      return { leave: () => leaving.abort(), gone: expect(answer).rejects.toThrow() };
    };
    /** Undefined when nobody waits for the preview. */
    const readers = (name: string) => previews['cache'].get(`chief/${name}.png`)?.readers;
    const until = (fact: () => void) => vi.waitFor(fact, { timeout: 5000 });
    const closed = Promise.withResolvers<void>();
    app.server.once('request', (_, response) => response.once('close', closed.resolve));
    const source = previews['source'].bind(previews);
    const looking = Promise.withResolvers<void>();
    previews['source'] = async (path) => {
      looking.resolve();
      await closed.promise;
      return source(path);
    };
    const send = vi.spyOn(previews, 'send');
    const early = ask('a');
    await looking.promise;
    early.leave();
    await early.gone;
    await send.mock.results[0]!.value;
    expect(started).toHaveLength(0);
    previews['source'] = source;
    send.mockRestore();

    const first = ask('a');
    await until(() => expect(started).toHaveLength(1));
    const second = ask('b');
    await until(() => expect(started).toHaveLength(2));
    const waiting = ask('c');
    const shared = ask('a');
    await until(() => expect([readers('c'), readers('a')]).toEqual([1, 2]));
    waiting.leave();
    first.leave();
    await until(() => expect([readers('c'), readers('a')]).toEqual([undefined, 1]));
    second.leave();
    await until(() => expect(started[1]!.signalCode).toBe('SIGKILL'));
    expect(started[0]!.signalCode).toBeNull();
    shared.leave();
    await until(() => expect(started[0]!.signalCode).toBe('SIGKILL'));
    expect(started).toHaveLength(2);
    const again = ask('c');
    await until(() => expect(started).toHaveLength(3));
    again.leave();
    await Promise.all([first, second, waiting, shared, again].map((request) => request.gone));
  } finally {
    children.seal();
    await Promise.all([children.settled(), app.close()]);
  }
});

test('a chat preview follows the published file version and remains private', async () => {
  const database = fixture();
  const db = fixture_path(database);
  const chief = join(dirname(db), 'files', 'chief');
  mkdirSync(chief, { recursive: true });
  const image = join(chief, 'photo.png');
  const children = new OneShotChildren();
  const app = await createApp(
    loadConfig(undefined, { REGULAR_STAFF_DB_PATH: db, REGULAR_STAFF_TEST_MODE: '1' }),
    {
      database,
      areas: [{ prefix: '', routes }],
      chatPreviews: new ChatPreviews(children),
    },
  );
  const original = '/files/chief/photo.png';
  const preview = '/files/chat-previews/chief/photo.png';
  const photo = (color: string) => {
    const generated = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=${color}:s=960x480`,
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-c:v',
        'png',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      { timeout: 5000 },
    );
    expect(generated.status, generated.stderr.toString()).toBe(0);
    return generated.stdout;
  };
  try {
    const missing = await app.inject(preview);
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['x-regular-staff-chat-preview']).toBe('missing');

    const before = photo('red');
    writeFileSync(image, before);
    utimesSync(image, 1000, 1000);
    const first = await app.inject(preview);
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-regular-staff-chat-preview']).toBe('ready');
    expect(first.rawPayload.readUInt32BE(16)).toBe(640);
    expect(first.rawPayload.readUInt32BE(20)).toBe(320);
    // A card cannot use a poster from the chat cache in place of an animation.
    const card = preview + '?card=1';
    const copy = await app.inject(card);
    expect(copy.headers['content-type']).toBe('image/png');
    expect(copy.rawPayload[25]).toBe(6); // RGBA
    expect((await app.inject(card)).headers.etag).toBe(copy.headers.etag);
    expect((await app.inject(original)).rawPayload).toEqual(before);

    const validators = { 'if-none-match': String(first.headers.etag) };
    expect((await app.inject({ url: preview, headers: validators })).statusCode).toBe(304);
    const headers = { authorization: 'Bearer invalid' };
    const deniedOriginal = await app.inject({ url: original, headers });
    const deniedPreview = await app.inject({ url: preview, headers });
    expect(deniedOriginal.statusCode).toBeGreaterThanOrEqual(400);
    expect(deniedPreview.statusCode).toBe(deniedOriginal.statusCode);
    expect(deniedPreview.json()).toEqual(deniedOriginal.json());
    expect(deniedPreview.headers['x-regular-staff-chat-preview']).toBeUndefined();

    writeFileSync(image, photo('blue'));
    utimesSync(image, 1000, 1000);
    const second = await app.inject({ url: preview, headers: validators });
    expect(second.statusCode).toBe(200);
    expect(second.rawPayload.equals(first.rawPayload)).toBe(false);

    const animation = spawnSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=s=32x32',
      '-frames:v',
      '2',
      '-threads',
      '1',
      '-f',
      'apng',
      'pipe:1',
    ]);
    expect(animation.status, animation.stderr.toString()).toBe(0);
    writeFileSync(image, animation.stdout);
    expect((await app.inject(card)).statusCode).toBe(415);
    expect((await app.inject(original)).rawPayload).toEqual(animation.stdout);

    const unreadable = Buffer.from('An invalid PNG remains downloadable.');
    writeFileSync(image, unreadable);
    expect((await app.inject(preview)).statusCode).toBe(415);
    expect((await app.inject(original)).rawPayload).toEqual(unreadable);
    unlinkSync(image);
    const removed = await app.inject({ url: preview, headers: validators });
    expect(removed.statusCode).toBe(404);
    expect(removed.headers['cache-control']).toBe('no-store');
  } finally {
    children.seal();
    await Promise.all([children.settled(), app.close()]);
  }
});
