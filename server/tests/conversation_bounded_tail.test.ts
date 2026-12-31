import { KeptMessagePages } from '../conversation/message_pages/kept.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { readSync } from 'node:fs';
import { mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pack_page } from '../cli/pack_page.ts';
import { read_handover } from '../conversation/runtime/handover.ts';
import { DatabaseReaders } from '../database_readers/index.ts';
import { checkpointDatabase } from '../core/database/index.ts';
import { attachment_size } from '../conversation/views/linked_media.ts';
import { expect, test, onTestFinished, vi } from 'vitest';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import { ResolvedConversationStart } from '../conversation/contracts.ts';
import {
  AgentMessageDeltaFrame,
  AgentMessageEventPayload,
  CommandReplyEventPayload,
  ManagerCreatedEventPayload,
  PromptEventPayload,
  TurnEndedEventPayload,
} from '../conversation/events.ts';
import { MessageImage, text_message_content } from '../conversation/message_content.ts';
import { ConversationViewLiveOutput } from '../conversation/views/live_output.ts';
import {
  conversation_view_frames,
  conversation_view_snapshot,
} from '../conversation/views/routes.ts';
import type { ConversationViewRuntime } from '../conversation/views/routes.ts';
import { ViewBodyChanged } from '../conversation/views/data/storage.ts';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, readFile: vi.fn(real.readFile) };
});
test('replay joins live publication without a hole and bounded views and page copies stay bounded', async () => {
  const database = fixture();
  const store = new ConversationStore(database, { integer_now: () => 100 });
  const tail = new ConversationViewLiveOutput();
  const id = 'bounded';
  const message_files = new ConversationMessageFiles(fixture_path(database));
  const photo = await message_files.keep(id, Buffer.from('fixture'), { media_type: 'image/jpeg' });
  const href = `/api/conversation/conversations/${id}/files/${photo.stored_file_id}`;
  const video = await message_files.keep(id, Buffer.from('video'), { media_type: 'video/mp4' });
  const clip = `/api/conversation/conversations/${id}/files/${video.stored_file_id}`;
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
  const readers = new DatabaseReaders(fixture_path(database), () =>
    checkpointDatabase(database, 'PASSIVE'),
  );
  onTestFinished(() => readers.close());
  expect(await attachment_size({ database, readers }, id, photo.stored_file_id)).toBeNull();
  store.append_events(id, [
    new PromptEventPayload({
      content: [
        ...text_message_content(`Begin [photo](${href}) [clip](${clip})`),
        new MessageImage({ ...photo, media_size: { width: 720, height: 480 } }),
      ],
      sender_label: 'owner',
      mode: 'queue',
    }),
  ]);
  expect(await read_handover({ store, readers }, id, false)).toContain(
    `Begin [photo](${href}) [clip](${clip})`,
  );
  let during_replay = false;
  const runtime: ConversationViewRuntime = {
    readers,
    database,
    message_files,
    message_pages: new KeptMessagePages(database, fixture_path(database), message_files),
    store,
    live_tail: tail,
    sse_heartbeat_ms: 100,
    async runtime_facts() {
      if (during_replay) {
        during_replay = false;
        // This commit is both in the snapshot and queued as a wake, so the wake must not repeat
        // its rows.
        for (const row of store.append_events(id, [
          new CommandReplyEventPayload({ reply_text: 'During replay' }),
        ])) {
          tail.publish_event(row);
        }
      }
      return { running: true, permissions: [], inputs: [] };
    },
  };
  // A commit between subscribe and snapshot must also invalidate the dock's handed-over turn for
  // the first page.
  const dock = conversation_view_frames(runtime, id, 'focus', false, null, []);
  await dock.next();
  await dock.return(undefined);
  // Risk: opening a long conversation in the main line stops every screen and agent. The error for an
  // old page position also loses its class between threads. Gap: no test opened one on a reader.
  const run = vi.spyOn(readers, 'run');
  during_replay = true;
  const frames = (async function* () {
    for await (const frame of conversation_view_frames(
      runtime,
      id,
      'full',
      true,
      null,
      [],
      {},
      true,
    ))
      yield frame ? `event: ${frame.event}\ndata: ${frame.data}\n\n` : ': keep-alive\n\n';
  })();
  try {
    const first = await frames.next();
    expect(first.value).toContain('event: snapshot');
    expect(first.value).toContain('"through_sequence":2');
    expect(first.value).toContain('During replay');
    expect(first.value).toContain(
      JSON.stringify({
        [href]: { kind: 'image', width: 720, height: 480 },
        [clip]: { kind: 'video' },
      }),
    );
    expect(run.mock.calls.map(([name, , lane]) => [name, lane])).toContainEqual([
      'conversation_opening',
      'conversation',
    ]);
    const position = {
      projection_version: 0,
      lens: 'full',
      scope: { kind: 'timeline', key: null },
      order: { sequence: 1, slot: 0 },
    } as const;
    const old_page = await readers.run(
      'conversation_page',
      { conversation_id: id, lens: 'full', cursor: position, direction: 'older', stopped: false },
      'conversation',
    );
    expect(JSON.parse(old_page.toString())).toEqual({ stale: expect.any(String) });
    run.mockClear();
    expect(await attachment_size(runtime, id, photo.stored_file_id)).toEqual({
      width: 720,
      height: 480,
    });
    expect(run).not.toHaveBeenCalled();
    run.mockImplementation((name, ...rest) =>
      name === 'attachment_hints'
        ? Promise.reject(new Error('The reader stopped'))
        : Reflect.apply(DatabaseReaders.prototype.run, readers, [name, ...rest]),
    );
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let i = 0; i < 2; i++) {
        const { page } = await conversation_view_snapshot(runtime, id, 'full', true);
        expect(page.items).toContainEqual(
          expect.objectContaining({
            linked_media: {
              [href]: { kind: 'image', width: 720, height: 480 },
              [clip]: { kind: 'video' },
            },
          }),
        );
      }
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
      run.mockRestore();
    }
    const repeated = await frames.next();
    expect(repeated.value).toContain('"from_sequence":2');
    expect(repeated.value).toContain('"upserts":[]');
    expect(repeated.value).toContain('"status_delta":{}');
    for (const row of store.append_events(id, [
      new ManagerCreatedEventPayload({ manager_id: 'm_notes', title: 'Field notes' }),
    ])) {
      tail.publish_event(row);
    }
    const live = await frames.next();
    expect(live.value).toContain('"from_sequence":2');
    expect(live.value).toContain('"through_sequence":3');
    // The released web reader cannot draw a Manager row, even when it arrives after opening.
    const history = await conversation_view_snapshot(runtime, id, 'focus', true);
    expect(live.value).toContain('Manager created: Field notes');
    expect(history.page.items.at(-1)).toMatchObject({
      row_kind: 'agent_message',
      body: { value: { content: [{ piece: 'text', text: 'Manager created: Field notes' }] } },
    });
    for (const screen of [
      { manager_links: true },
      { client: { kind: 'ios', device_id: 'phone', version: '1' } },
    ] as const) {
      const linked = await conversation_view_snapshot({ ...runtime, ...screen }, id, 'focus', true);
      expect(linked.page.items.at(-1)).toMatchObject({
        row_kind: 'manager_created',
        body: { value: { manager_id: 'm_notes', title: 'Field notes' } },
      });
    }
    tail.publish_frame(id, new AgentMessageDeltaFrame({ text_delta: 'Live 雪😀' }));
    const output = tail.output(id)!;
    expect(tail.read_chunk(id, output.reference, 0).text).toBe('Live 雪😀');
    const source = tail.open_content(id, output.reference);
    try {
      for (const row of store.append_events(id, [
        new TurnEndedEventPayload({ ending: 'completed' }),
      ])) {
        tail.publish_event(row);
      }
      expect(() => tail.read_chunk(id, output.reference, 0)).toThrow(ViewBodyChanged);
      const bytes = Buffer.alloc(output.byte_count);
      expect(readSync(source.fd, bytes, 0, bytes.length, null)).toBe(output.byte_count);
      expect(bytes.toString()).toBe('Live 雪😀');
    } finally {
      source.close();
    }
    for (const row of store.append_events(
      id,
      Array.from(
        { length: 129 },
        (_, index) => new CommandReplyEventPayload({ reply_text: String(index) }),
      ),
    )) {
      tail.publish_event(row);
    }
    expect((await frames.next()).value).toContain('"reason":"overflow"');
    expect((await frames.next()).done).toBe(true);

    // Risk: the copy of a page with many large videos read each of them, and tried again when
    // nothing could change. Gap: no test had a page above the limit.
    const ticket = create(database, { title: 'Films' });
    database.write((tx) =>
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [id, ticket.id]),
    );
    const folder = `/files/tickets/${ticket.id}/artifacts`;
    const artifacts = join(dirname(fixture_path(database)), folder);
    await mkdir(artifacts, { recursive: true });
    const films = Array.from({ length: 12 }, (_, index) => `film${index}.mp4`);
    const MIB = 1024 * 1024;
    for (const [name, size] of [
      ...films.map((film) => [film, 12] as const),
      ['huge.html', 65],
    ] as const) {
      await writeFile(join(artifacts, name), '');
      await truncate(join(artifacts, name), size * MIB);
    }
    await writeFile(join(artifacts, 'dot.png'), 'dot');
    await writeFile(
      join(artifacts, 'films.html'),
      films.map((film) => `<video src="${film}"></video>`).join('') + '<img src="dot.png">',
    );
    await writeFile(join(artifacts, 'late.html'), '<img src="late.png">');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    onTestFinished(async () => {
      await runtime.message_pages.close();
      timers.mockRestore();
    });
    const keep = (name: string) => {
      const [event] = store.append_events(id, [
        new AgentMessageEventPayload({
          content: text_message_content(`![Page](${folder}/${name})`),
        }),
      ]);
      runtime.message_pages.keep_new(event!);
      return async () => (await message_files.read(id, `page_${event!.sequence}_0`)).toString();
    };
    const names_read = () =>
      vi.mocked(readFile).mock.calls.map(([file]) => String(file).split('/').at(-1));
    const kept = await vi.waitFor(keep('films.html'), { timeout: 20_000 });
    expect(names_read().filter((name) => name?.endsWith('.mp4'))).toEqual([]);
    expect(kept.match(/src="panels-film:/g)).toHaveLength(4);
    // A small file after the large ones still fits.
    expect(kept.match(/src="data:/g)).toHaveLength(1);
    keep('huge.html');
    // Only the last page misses a file that can still come, so only it gets a new try.
    await vi.waitFor(keep('late.html'));
    const new_tries = () => timers.mock.calls.filter(([, wait]) => wait === 5_000);
    await vi.waitFor(() => expect(new_tries()).toHaveLength(1));
    expect(names_read()).not.toContain('huge.html');

    // A file that fills the space to the last character still fits.
    const whole = '<img src="data:image/png;base64,AAAA">';
    const page = '<img src="dot.png">';
    for (const [most, packed] of [
      [26, whole],
      [25, page],
    ] as const) {
      const read = async (_: string, most_bytes: number) =>
        most_bytes < 3 ? 'too_large' : Buffer.alloc(3);
      const limit = { most, too_large: new Set<string>() };
      expect(await pack_page(read, `${folder}/page.html`, page, new Set(), limit)).toBe(packed);
    }
  } finally {
    await frames.return(undefined);
    tail.close_subscriptions();
  }
});
