import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import { fixture } from './ticket_fixture.ts';
import type { ReadSql, TransactionSql, WriteOptions } from '../core/database/contracts.ts';
import { application_schema_seed } from '../core/database/admission.ts';
import { ConversationViewLiveOutput } from '../conversation/views/live_output.ts';
import { BODY_CHUNK_BYTES } from '../conversation/views/configuration.ts';
import {
  AgentMessageDeltaFrame,
  AgentMessageEventPayload,
  AgentTurnStartedEventPayload,
  ToolCallProgressFrame,
} from '../conversation/events.ts';
import { MessageText } from '../conversation/message_content.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import { ResolvedConversationStart } from '../conversation/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import {
  conversation_view_frames,
  type ConversationViewRuntime,
} from '../conversation/views/routes.ts';
import type { ConversationMessageFiles } from '../conversation/message_files.ts';
import { KeptMessagePages } from '../conversation/message_pages/kept.ts';
import { stringify_numeric_response } from '../core/http/numeric_intake.ts';
import { JsonNumber, stringify_numeric_json } from '../core/http/numeric_json.ts';
import { ResponseDepthError } from '../core/http/errors.ts';
import { remember_client_version } from '../client_versions/data.ts';
import type { ClientIdentity } from '../client_versions/contracts.ts';

test('live_output head_text matches read_chunk(0) across UTF-8 and 64 KiB boundaries and resets on turn changes', () => {
  const live = new ConversationViewLiveOutput();
  const sub = live.subscribe('c_head', 'full', { transcript: true, turn_key: 'turn:e1' });
  try {
    expect(live.head_text('c_head')).toBeNull();
    // Straddle the 64 KiB boundary with 4-byte emoji characters.
    const prefix = 'a'.repeat(BODY_CHUNK_BYTES - 2);
    live.publish_frame('c_head', new AgentMessageDeltaFrame({ text_delta: prefix }));
    const ref1 = live.output('c_head')!.reference;
    expect(live.head_text('c_head')).toBe(live.read_chunk('c_head', ref1, 0).text);

    live.publish_frame('c_head', new AgentMessageDeltaFrame({ text_delta: '🚀🎉tail' }));
    const ref2 = live.output('c_head')!.reference;
    expect(live.head_text('c_head')).toBe(live.read_chunk('c_head', ref2, 0).text);

    // Stream well past 64 KiB; head_text remains exact and finalized.
    for (let i = 0; i < 16; i++) {
      live.publish_frame('c_head', new AgentMessageDeltaFrame({ text_delta: 'x'.repeat(8192) }));
    }
    const ref3 = live.output('c_head')!.reference;
    expect(live.head_text('c_head')).toBe(live.read_chunk('c_head', ref3, 0).text);

    // Durable agent_message resets the live spool and head_text.
    live.publish_event({
      conversation_id: 'c_head',
      sequence: 2,
      payload: new AgentMessageEventPayload({
        content: [new MessageText({ text: 'done' })],
      }),
    });
    expect(live.head_text('c_head')).toBeNull();
  } finally {
    sub.close();
    live.close();
  }
});

test('conversation_view_frames skips SQLite reads on live-only streaming deltas and re-reads on durable events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-live-tail-perf-'));
  const path = join(root, 'test.sqlite');
  const rawDb = fixture();
  let readCount = 0;
  const database = {
    ...rawDb,
    read<T>(work: (sql: ReadSql) => T): T {
      readCount++;
      return rawDb.read(work);
    },
  };
  const live = new ConversationViewLiveOutput(join(root, 'spool'));
  const store = new ConversationStore(rawDb);
  const convId = 'c_stream_skip';
  store.create_conversation(
    new ResolvedConversationStart({
      conversation_id: convId,
      backend_key: parse_backend_instance_id('codex'),
      model: 'model',
      reasoning_effort: null,
      role_materials: null,
      workspace_folder: '/workspace',
      access: 'full',
    }),
  );
  store.append_events(convId, [
    new AgentTurnStartedEventPayload({ turn_number: 1, reason: 'run' }),
  ]);

  const message_files = {} as ConversationMessageFiles;
  const runtime: ConversationViewRuntime = {
    database,
    store,
    live_tail: live,
    message_files,
    message_pages: new KeptMessagePages(rawDb, path, message_files),
    sse_heartbeat_ms: 30_000,
    runtime_facts: async () => ({ running: true }),
  };

  const control: { close?: () => void } = {};
  const frames = conversation_view_frames(runtime, convId, 'full', true, null, [], control, true);
  try {
    const first = await frames.next();
    expect(first.done).toBe(false);
    expect(first.value?.event).toBe('snapshot');
    const readsAfterSnapshot = readCount;

    // Emit 20 live streaming deltas + 1 tool progress delta; none should trigger a SQLite read.
    for (let i = 0; i < 20; i++) {
      live.publish_frame(convId, new AgentMessageDeltaFrame({ text_delta: `chunk-${i} ` }));
      const next = await frames.next();
      expect(next.done).toBe(false);
      expect(next.value?.event).toBe('changes');
      const parsed = JSON.parse(next.value!.data);
      expect(parsed.status_delta.live_output.byte_count).toBeGreaterThan(0);
    }
    live.publish_frame(
      convId,
      new ToolCallProgressFrame({ tool_call_id: 'tc_1', detail: 'running step 1' }),
    );
    const toolFrame = await frames.next();
    expect(toolFrame.done).toBe(false);
    expect(JSON.parse(toolFrame.value!.data).status_delta.live_tool_key).toBe('tc_1');
    expect(readCount).toBe(readsAfterSnapshot);

    // Durable event must trigger a fresh SQLite read.
    const msgPayload = new AgentMessageEventPayload({
      content: [new MessageText({ text: 'final answer' })],
    });
    const [stored] = store.append_events(convId, [msgPayload]);
    live.publish_event(stored);
    const durableFrame = await frames.next();
    expect(durableFrame.done).toBe(false);
    expect(readCount).toBeGreaterThan(readsAfterSnapshot);
  } finally {
    control.close?.();
    await frames.return(undefined);
    live.close();
    rawDb.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('stringify_numeric_response matches stringify_numeric_json and enforces depth limits', () => {
  const plain = { ok: true, items: [{ id: 1, label: 'a', nested: [1, 2.5, null, 'x'] }] };
  expect(stringify_numeric_response(plain)).toBe(stringify_numeric_json(plain));

  const withJsonNumber = {
    count: new JsonNumber('9007199254740993'),
    ratio: new JsonNumber('1.5'),
  };
  expect(stringify_numeric_response(withJsonNumber)).toBe(stringify_numeric_json(withJsonNumber));

  const withSpecials = { big: 9007199254740993n, unsafe: 1e21 };
  expect(stringify_numeric_response(withSpecials)).toBe(stringify_numeric_json(withSpecials));

  expect(() => stringify_numeric_response({ a: { b: { c: 1 } } }, true, 2)).toThrow(
    ResponseDepthError,
  );
});

test('remember_client_version caches repeated checks within the precision window', () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-client-version-cache-'));
  const path = join(root, 'test.sqlite');
  const rawDb = createDatabaseFromSeed(path, application_schema_seed, () => {});
  let reads = 0;
  let writes = 0;
  const db = {
    ...rawDb,
    read<T>(work: (sql: ReadSql) => T): T {
      reads++;
      return rawDb.read(work);
    },
    write<T>(work: (tx: TransactionSql) => T, options?: WriteOptions): T {
      writes++;
      return rawDb.write(work, options);
    },
  };
  const identity: ClientIdentity = {
    kind: 'desktop',
    device_id: 'dev-1',
    version: '1.0.0',
    bridge_version: 11,
  };
  try {
    remember_client_version(db, identity, 1000);
    expect(reads).toBe(1);
    expect(writes).toBe(1);

    // Within 60s window with same declaration: 0 extra DB reads and 0 writes.
    for (let i = 1; i <= 50; i++) {
      remember_client_version(db, identity, 1000 + i);
    }
    expect(reads).toBe(1);
    expect(writes).toBe(1);

    // After 60s elapses: reads and updates last_seen_at.
    remember_client_version(db, identity, 1061);
    expect(reads).toBe(2);
    expect(writes).toBe(2);
  } finally {
    rawDb.close();
    rmSync(root, { recursive: true, force: true });
  }
});
