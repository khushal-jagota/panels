import { mkdtempSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import type { ReadSql, SqlParameters, TransactionSql } from '../../core/database/contracts.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { PromptDeliveryMode, ResolvedConversationStart } from '../contracts.ts';
import {
  AgentMessageDeltaFrame,
  AgentMessageEventPayload,
  ConversationTurnEnding,
  PermissionAskedEventPayload,
  PromptEventPayload,
  ToolCallFinishedEventPayload,
  ToolCallProgressFrame,
  ToolCallStatus,
  TurnEndedEventPayload,
  UserInputRequestedEventPayload,
} from '../events.ts';
import { text_message_content } from '../message_content.ts';
import { canonical_json } from '../record/codec.ts';
import { apply_facts } from '../record/data/lifecycle.ts';
import { ConversationStore } from '../record/data/store.ts';
import { LifecycleOperation, LifecycleStatus } from '../record/lifecycle.ts';
import { BODY_CHUNK_BYTES } from './configuration.ts';
import {
  ViewBodyChanged,
  ViewBodyRequestInvalid,
  encode_wire,
  iter_body_content,
} from './data/storage.ts';
import { ConversationViewLiveOutput } from './live_output.ts';

function reference_encode_wire(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return canonical_json(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(reference_encode_wire).join(',') + ']';
  }
  return (
    '{' +
    Object.entries(value)
      .map(([key, child]) => JSON.stringify(key) + ':' + reference_encode_wire(child))
      .join(',') +
    '}'
  );
}

test('store hot-path queries use covering/partial indexes and preserve exact results', () => {
  const database = fixture();
  try {
    const store = new ConversationStore(database);
    for (const conversation_id of ['c_perm', 'c_input', 'c_done']) {
      store.create_conversation(
        new ResolvedConversationStart({
          conversation_id,
          backend_key: parse_backend_instance_id('codex'),
          model: 'model',
          reasoning_effort: null,
          role_materials: null,
          workspace_folder: '/workspace',
          access: 'full',
        }),
      );
    }

    const prompt = new PromptEventPayload({
      content: text_message_content('hello'),
      sender_label: 'owner',
      mode: PromptDeliveryMode.queue,
    });
    store.append_events('c_perm', [
      prompt,
      new PermissionAskedEventPayload({
        ask_id: 'ask_1',
        title: 'Run shell',
        detail: 'ls',
        options: [],
      }),
    ]);
    store.append_events('c_input', [
      prompt,
      new UserInputRequestedEventPayload({
        request_id: 'req_1',
        questions: [],
      }),
    ]);
    store.append_events('c_done', [
      prompt,
      new TurnEndedEventPayload({ ending: ConversationTurnEnding.completed }),
    ]);
    database.write((tx) => {
      apply_facts(tx, 'c_perm', [
        {
          kind: 'turn',
          identity: 'turn:1',
          turn_number: 1,
          operation: LifecycleOperation.turn,
          status: LifecycleStatus.running,
          provider_identity: null,
        },
        {
          kind: 'request',
          identity: 'ask_1',
          turn_number: 1,
          operation: LifecycleOperation.permission,
          status: LifecycleStatus.pending,
          provider_identity: null,
        },
      ]);
      apply_facts(tx, 'c_input', [
        {
          kind: 'turn',
          identity: 'turn:1',
          turn_number: 1,
          operation: LifecycleOperation.turn,
          status: LifecycleStatus.running,
          provider_identity: null,
        },
        {
          kind: 'request',
          identity: 'req_1',
          turn_number: 1,
          operation: LifecycleOperation.user_input,
          status: LifecycleStatus.pending,
          provider_identity: null,
        },
      ]);
      apply_facts(tx, 'c_done', [
        {
          kind: 'turn',
          identity: 'turn:1',
          turn_number: 1,
          operation: LifecycleOperation.turn,
          status: LifecycleStatus.completed,
          provider_identity: null,
        },
        {
          kind: 'request',
          identity: 'ask_done',
          turn_number: 1,
          operation: LifecycleOperation.permission,
          status: LifecycleStatus.answered,
          provider_identity: null,
        },
      ]);
    });

    const plans: string[] = [];
    const wrapSql = <S extends ReadSql>(sql: S): S => {
      const recordPlan = (query: string, parameters?: SqlParameters) => {
        for (const row of sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, parameters)) {
          plans.push(row.detail);
        }
      };
      return {
        ...sql,
        all<Row>(query: string, parameters?: SqlParameters): Row[] {
          recordPlan(query, parameters);
          return sql.all<Row>(query, parameters);
        },
        get<Row>(query: string, parameters?: SqlParameters): Row | undefined {
          recordPlan(query, parameters);
          return sql.get<Row>(query, parameters);
        },
      };
    };

    const observed_database = {
      read: <T>(work: (sql: ReadSql) => T): T => database.read((sql) => work(wrapSql(sql))),
      write: <T>(work: (tx: TransactionSql) => T): T =>
        database.write((tx) => work(wrapSql(tx) as TransactionSql)),
      close: () => database.close(),
    };
    const observed = new ConversationStore(observed_database);

    // 1. has_delivered_prompt
    plans.length = 0;
    expect(observed.has_delivered_prompt('c_perm')).toBe(true);
    expect(observed.has_delivered_prompt('c_missing')).toBe(false);
    expect(plans).toHaveLength(2);
    for (const detail of plans) {
      expect(detail).toContain(
        'COVERING INDEX conversation_event_kind (conversation_id=? AND kind=?)',
      );
    }

    // 2. conversations_with_waiting_permission_asks
    plans.length = 0;
    expect(observed.conversations_with_waiting_permission_asks()).toEqual(['c_perm']);
    expect(plans.some((detail) => detail.includes('INDEX navigation_lifecycle_unresolved'))).toBe(
      true,
    );

    // 3. reconcile_in_transaction
    plans.length = 0;
    observed_database.write((tx) => observed.reconcile_in_transaction(tx, new Map()));
    expect(
      plans.some((detail) => detail.includes('COVERING INDEX navigation_lifecycle_unresolved')),
    ).toBe(true);
    // After reconciliation with no open runs, waiting permission asks are settled as unavailable.
    expect(store.conversations_with_waiting_permission_asks()).toEqual([]);
  } finally {
    database.close();
  }
});

test('encode_wire and iter_body_content match reference wire bytes and chunk UTF-8 safely', () => {
  const sample = {
    z_first: 1,
    a_second: 'Hello 雪😀 world',
    nested: [null, true, false, 0, -42.5, { b: 'two', a: 'one' }],
    large: ('abc雪😀' + 'x'.repeat(17)).repeat(4000),
  };

  const actual = encode_wire(sample);
  const expected = reference_encode_wire(sample);
  expect(actual).toBe(expected);

  const chunks = [...iter_body_content(sample)];
  expect(chunks.length).toBeGreaterThan(1);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const chunk of chunks) {
    expect(chunk.byteLength).toBeGreaterThan(0);
    expect(chunk.byteLength).toBeLessThanOrEqual(BODY_CHUNK_BYTES);
    expect(() => decoder.decode(chunk)).not.toThrow();
  }
  expect(Buffer.concat(chunks).toString('utf8')).toBe(expected);

  // Validation parity with canonical_json / wire_fragments.
  expect(() => encode_wire({ bad: Number.NaN })).toThrow('non-finite event number');
  expect(() => encode_wire({ bad: Number.POSITIVE_INFINITY })).toThrow('non-finite event number');
  expect(() => encode_wire([Number.NEGATIVE_INFINITY])).toThrow('non-finite event number');
  expect(() => encode_wire(undefined)).toThrow(TypeError);
  expect(() => encode_wire({ missing: undefined })).toThrow(TypeError);
  expect(() => encode_wire([() => {}])).toThrow(TypeError);
  expect(() => encode_wire({ sym: Symbol('x') })).toThrow(TypeError);
});

test('ConversationViewLiveOutput buffers deltas and keeps tool progress in memory with full read_chunk/open_content semantics', () => {
  const live = new ConversationViewLiveOutput(mkdtempSync(join(tmpdir(), 'live-hot-')));
  try {
    const sub = live.subscribe('c', 'full', { transcript: true, turn_key: 'turn:e1' });

    // Small in-memory delta stream (< SPOOL_FLUSH_BYTES)
    live.publish_frame('c', new AgentMessageDeltaFrame({ text_delta: 'Hello ' }));
    live.publish_frame('c', new AgentMessageDeltaFrame({ text_delta: '雪😀!' }));
    const smallOut = live.output('c')!;
    expect(smallOut.byte_count).toBe(Buffer.byteLength('Hello 雪😀!'));
    expect(live.read_chunk('c', smallOut.reference, 0)).toMatchObject({
      offset: 0,
      text: 'Hello 雪😀!',
      next_offset: null,
    });
    // Mid-UTF-8 byte offset must still throw ViewBodyRequestInvalid.
    expect(() => live.read_chunk('c', smallOut.reference, 7)).toThrow(ViewBodyRequestInvalid);

    // Large stream (> BODY_CHUNK_BYTES) flushes to spool file and paginates across UTF-8 boundaries.
    const repeatBlock = 'Line 雪😀 0123456789\n';
    for (let i = 0; i < 4000; i++) {
      live.publish_frame('c', new AgentMessageDeltaFrame({ text_delta: repeatBlock }));
    }
    const expectedText = 'Hello 雪😀!' + repeatBlock.repeat(4000);
    const largeOut = live.output('c')!;
    expect(largeOut.byte_count).toBe(Buffer.byteLength(expectedText));

    let offset: number | null = 0;
    let reconstructed = '';
    while (offset !== null) {
      const chunk = live.read_chunk('c', largeOut.reference, offset);
      reconstructed += chunk.text;
      offset = chunk.next_offset;
    }
    expect(reconstructed).toBe(expectedText);

    // open_content on live survives an agent_message reset.
    const liveFd = live.open_content('c', largeOut.reference);
    try {
      live.publish_event({
        conversation_id: 'c',
        sequence: 2,
        payload: new AgentMessageEventPayload({ content: text_message_content('done') }),
      });
      expect(live.output('c')?.byte_count).toBe(0);
      expect(() => live.read_chunk('c', largeOut.reference, 0)).toThrow(ViewBodyChanged);
      const buf = Buffer.alloc(largeOut.byte_count);
      let readTotal = 0;
      while (readTotal < buf.byteLength) {
        const n = readSync(liveFd.fd, buf, readTotal, buf.byteLength - readTotal, null);
        if (n === 0) break;
        readTotal += n;
      }
      expect(buf.subarray(0, readTotal).toString('utf8')).toBe(expectedText);
    } finally {
      liveFd.close();
    }

    // ToolCallProgressFrame stays in memory, bumps version monotonically, and supports open_content.
    live.publish_frame(
      'c',
      new ToolCallProgressFrame({ tool_call_id: 'tc_1', detail: 'step 1 雪' }),
    );
    const ref1 = live.progress('c')!;
    expect(ref1.byte_count).toBe(Buffer.byteLength('step 1 雪'));
    expect(live.read_chunk('c', ref1, 0).text).toBe('step 1 雪');

    live.publish_frame(
      'c',
      new ToolCallProgressFrame({ tool_call_id: 'tc_1', detail: 'step 2 😀' }),
    );
    const ref2 = live.progress('c', 'tc_1')!;
    expect(ref2.version).not.toBe(ref1.version);
    expect(() => live.read_chunk('c', ref1, 0)).toThrow(ViewBodyChanged);
    expect(live.read_chunk('c', ref2, 0).text).toBe('step 2 😀');

    const progFd = live.open_content('c', ref2);
    try {
      live.publish_event({
        conversation_id: 'c',
        sequence: 3,
        payload: new ToolCallFinishedEventPayload({
          tool_call_id: 'tc_1',
          tool_call_status: ToolCallStatus.completed,
          detail: 'ok',
        }),
      });
      expect(live.progress('c')).toBeNull();
      expect(live.latest_tool_id('c')).toBeNull();
      expect(() => live.read_chunk('c', ref2, 0)).toThrow(ViewBodyChanged);

      const buf = Buffer.alloc(ref2.byte_count);
      expect(readSync(progFd.fd, buf, 0, buf.byteLength, null)).toBe(ref2.byte_count);
      expect(buf.toString('utf8')).toBe('step 2 😀');
    } finally {
      progFd.close();
    }

    sub.close();
  } finally {
    live.close();
  }
});
