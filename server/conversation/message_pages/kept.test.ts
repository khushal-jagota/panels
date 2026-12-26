import { mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { pack_page } from '../../cli/pack_page.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { create, fixture, fixture_path } from '../../tests/ticket_fixture.ts';
import { ResolvedConversationStart } from '../contracts.ts';
import { AgentMessageEventPayload } from '../events.ts';
import { text_message_content } from '../message_content.ts';
import { ConversationStore } from '../record/data/store.ts';
import { ConversationMessageFiles } from '../record/message_files.ts';
import { KeptMessagePages } from './kept.ts';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, readFile: vi.fn(real.readFile) };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const MIB = 1024 * 1024;

// Risk: a page with many large videos read each of them, and tried again when nothing could change.
// Gap: no test had a page above the limit.
test('a file that cannot fit is not read, and only a file that can still come starts a new try', async () => {
  const database = fixture();
  const path = fixture_path(database);
  const ticket = create(database, { title: 'Films' });
  const artifacts = join(dirname(path), 'files', 'tickets', ticket.id, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  const films = Array.from({ length: 12 }, (_, index) => `film${index}.mp4`);
  for (const [name, size] of [
    ...films.map((film) => [film, 12 * MIB] as const),
    ['huge.html', 65 * MIB] as const,
  ]) {
    await writeFile(join(artifacts, name), '');
    await truncate(join(artifacts, name), size);
  }
  await writeFile(join(artifacts, 'dot.png'), 'dot');
  const page = films.map((film) => `<video src="${film}"></video>`).join('');
  await writeFile(join(artifacts, 'films.html'), `${page}<img src="dot.png">`);
  await writeFile(join(artifacts, 'late.html'), '<img src="late.png">');

  const id = 'films';
  const store = new ConversationStore(database, { integer_now: () => 100 });
  store.create_conversation(
    new ResolvedConversationStart({
      conversation_id: id,
      backend_key: parse_backend_instance_id('codex'),
      model: 'model',
      reasoning_effort: null,
      role_materials: null,
      workspace_folder: '/fixture',
      access: 'full',
    }),
  );
  database.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [id, ticket.id]),
  );
  const files = new ConversationMessageFiles(path);
  const pages = new KeptMessagePages(database, path, files);
  onTestFinished(() => pages.close());
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const new_tries = () => timers.mock.calls.filter(([, wait]) => wait === 5_000).length;
  const keep = (name: string) => {
    const text = `![Page](/files/tickets/${ticket.id}/artifacts/${name})`;
    const [event] = store.append_events(id, [
      new AgentMessageEventPayload({ content: text_message_content(text) }),
    ]);
    pages.keep_new(event!);
    return async () => (await files.read(id, `page_${event!.sequence}_0`)).toString();
  };
  const read_names = () =>
    vi.mocked(readFile).mock.calls.map(([file]) => String(file).split('/').at(-1));

  const kept = await vi.waitFor(keep('films.html'), { timeout: 20_000 });
  expect(read_names().filter((name) => name?.endsWith('.mp4'))).toEqual(films.slice(0, 3));
  // A small file after the large ones still fits.
  expect(kept.match(/src="data:/g)).toHaveLength(4);

  keep('huge.html');
  // The try for this page is the last one, so the pages before it had their time.
  await vi.waitFor(keep('late.html'));
  await vi.waitFor(() => expect(new_tries()).toBe(1));
  expect(read_names()).not.toContain('huge.html');
});

test('a file that fills the space to the last character still fits', async () => {
  const whole = 'data:image/png;base64,AAAA';
  const pack = async (most: number) => {
    const too_large = new Set<string>();
    const html = await pack_page(
      async (_, most_bytes) => (most_bytes < 3 ? 'too_large' : Buffer.alloc(3)),
      '/files/tickets/t_abcdefgh/artifacts/page.html',
      '<img src="dot.png">',
      new Set(),
      { most, too_large },
    );
    return { html, too_large: [...too_large] };
  };
  expect(await pack(whole.length)).toEqual({ html: `<img src="${whole}">`, too_large: [] });
  expect(await pack(whole.length - 1)).toEqual({
    html: '<img src="dot.png">',
    too_large: ['dot.png'],
  });
});
