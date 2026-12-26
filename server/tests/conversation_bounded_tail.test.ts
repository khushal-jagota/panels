import { KeptMessagePages } from '../conversation/message_pages/kept.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { readSync } from 'node:fs';
import { DatabaseReaders } from '../database_readers/index.ts';
import { checkpointDatabase } from '../core/database/index.ts';
import { attachment_size } from '../conversation/views/linked_media.ts';
import { expect, test, onTestFinished, vi } from 'vitest';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import { ResolvedConversationStart } from '../conversation/contracts.ts';
import {
  AgentMessageDeltaFrame,
  CommandReplyEventPayload,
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
test('replay joins live publication without a hole and bounded views reset safely', async () => {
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
    const run = vi.spyOn(readers, 'run');
    readers.seal();
    expect(await attachment_size(runtime, id, photo.stored_file_id)).toEqual({
      width: 720,
      height: 480,
    });
    expect(run).not.toHaveBeenCalled();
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
      new CommandReplyEventPayload({ reply_text: 'After replay' }),
    ])) {
      tail.publish_event(row);
    }
    const live = await frames.next();
    expect(live.value).toContain('"from_sequence":2');
    expect(live.value).toContain('"through_sequence":3');
    expect(live.value).toContain('After replay');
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
  } finally {
    await frames.return(undefined);
    tail.close_subscriptions();
  }
});
