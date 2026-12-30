import { test, expect, vi, afterEach } from 'vitest';
import { EventEmitter, once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';
import { MachinePresence } from '../transport/presence.ts';
import { MachineOutboxSender } from '../transport/outbox.ts';
import type { OutboxSenderOptions } from '../transport/outbox.ts';
import { ExecutorHttpError } from '../transport/errors.ts';
import type { ItemRow } from '../storage/contracts.ts';
import type { ItemBatch, ItemBatchReply } from '../../wire.generated.ts';

const child = {
  executor_incarnation: 'incarnation',
  conversation_id: 'conversation',
  child_id: 'child',
};
function row(id: string, sequence: number, conversation_id = 'conversation'): ItemRow {
  return {
    sequence,
    submission_id: id,
    conversation_id,
    child_id: 'child',
    kind: 'backend_event',
    payload_json: Buffer.from(
      JSON.stringify({ payload: { child: { ...child, conversation_id }, event: id }, files: [] }),
    ),
    receipt_json: null,
  };
}
function accepted(batch: ItemBatch): ItemBatchReply {
  return {
    receipts: batch.items.map(({ envelope }) => ({
      sender_id: 'sender',
      submission_id: envelope.submission_id,
      disposition: 'accepted',
      result: {},
      accepted_at_vps_ms: 1,
    })),
    stop: null,
  };
}
/** `previous` restarts the sender over the same saved rows and used contact time. */
function fixture(
  post: OutboxSenderOptions['client']['post_items'],
  previous?: { rows: ItemRow[]; used: Map<string, number> },
) {
  const rows: ItemRow[] = previous?.rows ?? [],
    events = new EventEmitter(),
    used = previous?.used ?? new Map<string, number>(),
    warnings: string[] = [];
  const presence = new MachinePresence({
    application_revision: 'test',
    executor_incarnation: 'incarnation',
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
  });
  const receipts: { id: string; result: unknown }[] = [];
  const pending = (id?: string) =>
    rows.filter((r) => r.receipt_json === null && (id === undefined || r.conversation_id === id));
  const sender = new MachineOutboxSender({
    store: {
      root: '/unused',
      sender_id: 'sender',
      pending_events: events,
      pending,
      pending_conversations: () =>
        [...new Set(pending().map((r) => r.conversation_id))].map(
          (id) => [id, pending(id)[0]!.sequence] as const,
        ),
      spend_delivery_contact(id, contact_ms) {
        used.set(id, (used.get(id) ?? 0) + contact_ms);
        return used.get(id)!;
      },
      async fail_delivery(id, receipt, _reason, done) {
        rows.find((r) => r.submission_id === id)!.receipt_json = receipt;
        done();
      },
      async acknowledge(id, _sender, body, done) {
        rows.find((r) => r.submission_id === id)!.receipt_json = body;
        done();
      },
    },
    client: { post_items: post },
    contact_ms: () => presence.contact_ms,
    notify_confirmed(receipt) {
      receipts.push({ id: receipt.submission_id, result: receipt.result });
      events.emit('confirmed');
    },
    warn(message) {
      warnings.push(message);
      events.emit('warning');
    },
    on_failure(error) {
      events.emit('failure', error);
    },
  });
  return {
    rows,
    used,
    presence,
    sender,
    warnings,
    receipts,
    pending,
    events,
    stop: () => sender.stop({ deadline: performance.now() / 1000 + 5 }),
  };
}
async function flush() {
  await setImmediate();
  await setImmediate();
}
function fake_time() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(1_000_000);
}
/** Time passes. In contact, the real lease rule accepts one lease every ten seconds. */
async function pass(f: ReturnType<typeof fixture>, seconds: number, contact: boolean) {
  for (let second = 0; second < seconds; second++) {
    if (contact && second % 10 === 0) f.presence.accepted();
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
  }
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('a committed append wakes an idle sender and shutdown retains a transient item', async () => {
  const f = fixture(async (_, batch) => {
    if (batch.items[0]!.envelope.submission_id === 'retry') throw new Error('offline');
    return accepted(batch);
  });
  f.sender.start();
  await flush();
  const confirmed = once(f.events, 'confirmed');
  f.rows.push(row('item', 1));
  f.events.emit('pending');
  await confirmed;
  const failed = once(f.events, 'warning');
  f.rows.push(row('retry', 2));
  f.events.emit('pending');
  await failed;
  await f.stop();
  expect(f.pending().map((r) => r.submission_id)).toEqual(['retry']);
  expect(f.warnings[0]).toContain('sequence=2 attempt=1 retry_in=1s: Error: offline');
});

test('transient HTTP and retry_later failures keep bounded backoff and real diagnostics', async () => {
  fake_time();
  let calls = 0;
  let offline = false;
  const f = fixture(async (_, batch) => {
    calls++;
    if (offline) throw new Error('offline');
    if (calls === 1) throw new ExecutorHttpError(502, 'bad_gateway', 'upstream unavailable');
    if (calls === 2) throw new ExecutorHttpError(503, 'unavailable', 'server busy');
    if (calls === 3)
      return {
        receipts: [],
        stop: {
          sequence: batch.items[0]!.envelope.sequence,
          reason: 'retry_later',
          message: 'This item is still being saved; send it again',
          missing_files: [],
        },
      };
    return accepted(batch);
  });
  f.rows.push(row('message', 1));
  f.sender.start();
  await flush();
  expect(calls).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);
  await flush();
  expect(calls).toBe(2);
  await vi.advanceTimersByTimeAsync(2000);
  await flush();
  expect(calls).toBe(3);
  await vi.advanceTimersByTimeAsync(4000);
  await flush();
  expect(calls).toBe(4);
  expect(f.pending()).toEqual([]);
  expect(f.warnings).toEqual(
    expect.arrayContaining([
      expect.stringContaining('HTTP 502 bad_gateway: upstream unavailable'),
      expect.stringContaining('HTTP 503 unavailable: server busy'),
      expect.stringContaining('retry_later: This item is still being saved; send it again'),
    ]),
  );

  // The home returns during the 32-second wait. A wake must not send early or lose the item.
  offline = true;
  f.presence.accepted();
  f.rows.push(row('restart', 2));
  f.events.emit('pending');
  await flush();
  await vi.advanceTimersByTimeAsync(31_000);
  await flush();
  expect(calls).toBe(10);
  offline = false;
  await vi.advanceTimersByTimeAsync(9_000);
  f.presence.accepted();
  f.events.emit('pending');
  await flush();
  await vi.advanceTimersByTimeAsync(22_999);
  await flush();
  expect(calls).toBe(10);
  expect(f.pending().map((item) => item.submission_id)).toEqual(['restart']);
  await vi.advanceTimersByTimeAsync(1);
  await flush();
  expect(calls).toBe(11);
  expect(f.pending()).toEqual([]);
  expect(f.receipts.map((receipt) => receipt.id)).toEqual(['message', 'restart']);
  await f.stop();
});

// Gap: the old cases put one bad CLI write alone in its batch, so they missed that a bad event
// expired every good event sent with it.
test('a permanently bad item is set aside after seven minutes of contact, and later items arrive in order', async () => {
  fake_time();
  const delivered: string[] = [],
    reported: string[] = [];
  const post: OutboxSenderOptions['client']['post_items'] = async (_, batch) => {
    const [first] = batch.items;
    if (first!.sender_refusal != null) {
      reported.push(first!.envelope.submission_id);
      const reply = accepted(batch);
      // The home saved `held` before, so it answers with that first receipt.
      if (first!.envelope.submission_id === 'bad') reply.receipts[0]!.disposition = 'refused';
      return reply;
    }
    if (batch.items.some(({ envelope }) => ['bad', 'held'].includes(envelope.submission_id)))
      throw new ExecutorHttpError(500, 'broken', 'cannot save this item');
    delivered.push(...batch.items.map(({ envelope }) => envelope.submission_id));
    return accepted(batch);
  };
  const before = fixture(post);
  before.rows.push(row('good', 1), row('bad', 2), row('message', 3), row('turn_end', 4));
  before.rows.push(row('held', 5, 'other'));
  before.sender.start();
  await flush();
  await pass(before, 200, true);
  await before.stop();
  // A restart keeps the used time. Only the time since the last try, at most a minute, is lost.
  const f = fixture(post, before);
  f.sender.start();
  await flush();
  await pass(f, 210, true);
  expect(delivered).toEqual(['good']);
  expect(reported).toEqual([]);
  await pass(f, 130, true);
  expect(reported.sort()).toEqual(['bad', 'held']);
  expect(delivered).toEqual(['good', 'message', 'turn_end']);
  expect(f.pending()).toEqual([]);
  expect(f.receipts.find((receipt) => receipt.id === 'bad')!.result).toMatchObject({
    local_delivery_failure: true,
    delivery_outcome: 'refused',
    error: { message: expect.stringContaining('HTTP 500 broken: cannot save this item') },
  });
  expect(f.receipts.find((receipt) => receipt.id === 'held')!.result).toEqual({});
  await f.stop();
});

test('four active senders rotate after one batch before a busy conversation gets another slot', async () => {
  const calls: string[] = [],
    releases: (() => void)[] = [];
  const f = fixture(async (id, batch) => {
    calls.push(id);
    await new Promise<void>((resolve) => releases.push(resolve));
    return accepted(batch);
  });
  for (let index = 0; index < 6; index++) {
    const item = row(`item${index}`, index + 1, `c${index}`);
    item.kind = 'cli_write';
    f.rows.push(item);
  }
  const again = row('again', 7, 'c0');
  again.kind = 'cli_write';
  f.rows.push(again);
  f.sender.start();
  await flush();
  expect(calls).toEqual(['c0', 'c1', 'c2', 'c3']);
  releases.shift()!();
  await flush();
  expect(calls[4]).toBe('c4');
  releases.shift()!();
  await flush();
  expect(calls[5]).toBe('c5');
  releases.shift()!();
  await flush();
  expect(calls[6]).toBe('c0');
  for (const release of releases) release();
  await flush();
  expect(f.pending()).toEqual([]);
  await f.stop();
});

// A home that is closed for an update still accepts leases, so contact alone does not show that an
// item had its chance.
test('a home that is closed for writes and an hour away use no item time, and only a relayed command is too old', async () => {
  fake_time();
  let away = false,
    closed = false,
    recovered = false;
  const delivered: string[] = [];
  const f = fixture(async (_, batch) => {
    if (away) throw new Error('offline');
    if (closed) throw new ExecutorHttpError(503, 'retry_later', 'home is closed for an update');
    // One ordinary refusal after the wait sets the item aside if either wait was counted.
    if (!recovered) {
      recovered = true;
      throw new ExecutorHttpError(503, 'unavailable', 'home is starting');
    }
    for (const { envelope, sender_refusal } of batch.items)
      delivered.push(sender_refusal == null ? envelope.submission_id : 'set aside');
    return accepted(batch);
  });
  f.sender.start();
  await pass(f, 30, true);
  closed = true;
  f.rows.push(row('message', 1), row('answer', 2), row('turn_end', 3));
  f.events.emit('pending');
  await pass(f, 600, true);
  expect(f.pending()).toHaveLength(3);
  // Risk: a relayed command, such as a Worker restart, runs hours late and stops new work. A
  // message is still useful then.
  const command = row('command', 4),
    message = row('late message', 5);
  for (const item of [command, message]) item.kind = 'cli_write';
  command.payload_json = Buffer.from(
    JSON.stringify({ ...JSON.parse(command.payload_json.toString()), relayed_at_ms: Date.now() }),
  );
  f.rows.push(command, message);
  closed = false;
  // The absence comes last: a try at a closed home would drop a wrongly counted hour.
  away = true;
  await pass(f, 3600, false);
  expect(f.pending()).toHaveLength(5);
  away = false;
  await pass(f, 121, true);
  expect(delivered).toEqual(['message', 'answer', 'turn_end', 'set aside', 'late message']);
  expect(f.receipts.map((receipt) => receipt.result)).toEqual([{}, {}, {}, {}, {}]);
  await f.stop();
});

test('a receipted prefix cannot expire its newer successor while the home defers it', async () => {
  fake_time();
  let deferred = false;
  const f = fixture(async (_, batch) => {
    const newer = batch.items.find((item) => item.envelope.submission_id === 'newer');
    if (newer && !deferred) {
      deferred = true;
      return {
        receipts: accepted(batch).receipts.filter((receipt) => receipt.submission_id === 'earlier'),
        stop: {
          sequence: newer.envelope.sequence,
          reason: 'retry_later',
          message: 'home is busy',
          missing_files: [],
        },
      };
    }
    return accepted(batch);
  });
  f.rows.push(row('earlier', 1), row('newer', 2));
  f.used.set('earlier', 419_000);
  f.sender.start();
  await flush();
  await pass(f, 4, true);
  expect(f.pending()).toEqual([]);
  expect(f.receipts.map((receipt) => receipt.id)).toEqual(['earlier', 'newer']);
  expect(
    f.receipts.every(
      (receipt) => !(receipt.result as Record<string, unknown>).local_delivery_failure,
    ),
  ).toBe(true);
  await f.stop();
});
