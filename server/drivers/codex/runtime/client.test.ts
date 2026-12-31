import { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { enter_first_start } from '../../core/first_start.ts';
import { CodexAppServerClient, CodexOutputLineLimitExceeded, CodexWireFailed } from './client.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from './configuration.ts';
import { OUTPUT_LINE_LIMIT_REASON } from '../../../conversation/backends/safe_failures.ts';
import { stringify_numeric_json } from '../../../core/http/numeric_json.ts';
import { WorkerSupervisor } from '../../../worker_supervision/service.ts';
import { WorkerScratch } from '../../../conversation/worker_scratch.ts';
import { worker_supervision_fixture } from '../../../conversation/backends/testing/worker_supervision_fixture.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import { spawn_owned_process } from '../../../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../../../lifecycle/owned_processes.ts';
import { ensure_cli_compatible } from '../../../conversation/backends/cli_compatibility.ts';
import * as records from '../../../worker_supervision/records.ts';
import { uncontained_worker_supervision } from '../../testing/uncontained_supervision.ts';

vi.mock('../../../lifecycle/owned_processes.ts', async (original) => ({
  ...(await original<typeof import('../../../lifecycle/owned_processes.ts')>()),
  spawn_owned_process: vi.fn(),
}));
vi.mock('../../../conversation/backends/cli_compatibility.ts', async (original) => ({
  ...(await original<typeof import('../../../conversation/backends/cli_compatibility.ts')>()),
  ensure_cli_compatible: vi.fn(async () => {}),
}));
afterEach(() => vi.restoreAllMocks());

function fake() {
  const child = Object.assign(new EventEmitter(), {
    pid: 12345,
    exitCode: null as number | null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let exit!: () => void;
  const exited = new Promise<void>((resolve) => {
    exit = resolve;
  });
  const owned = {
    child,
    exited,
    output_failed: new Promise<Error>(() => {}),
    output_error: null,
    stop: vi.fn(async () => {
      child.exitCode = 0;
      exit();
      child.stdout.end();
      child.stderr.end();
    }),
  };
  return {
    child,
    owned,
    finish() {
      child.exitCode = 0;
      exit();
    },
  };
}
function client_fixture(worker_supervision?: WorkerSupervisionRuntime, wire = fake()) {
  const wire_spawned = vi.fn();
  vi.mocked(spawn_owned_process).mockImplementationOnce(async (_argv, options) => {
    wire_spawned();
    options.on_created?.(wire.owned as unknown as OwnedProcess);
    return wire.owned as unknown as OwnedProcess;
  });
  const notifications: unknown[] = [];
  const warnings: string[] = [];
  const ended: string[] = [];
  const client = new CodexAppServerClient({
    child_processes: new ChildProcesses(),
    worker_supervision,
    description: 'synthetic',
    warning: (message) => warnings.push(message),
    handler: {
      async on_notification(method, value) {
        notifications.push([method, value]);
      },
      async on_server_request() {},
      async on_child_ended() {
        ended.push('ended');
      },
    },
  });
  const launch_options = {
    argv: ['/synthetic/codex', 'app-server'],
    environment: { REGULAR_STAFF_TICKET_ID: 'inherited-only' },
    working_directory: '/tmp',
  };
  return { client, wire, notifications, warnings, ended, launch_options, wire_spawned };
}
async function start() {
  const fixture = client_fixture();
  const worker_create = vi.spyOn(WorkerSupervisor, 'create');
  await fixture.client.start(fixture.launch_options);
  expect(worker_create).not.toHaveBeenCalled();
  return fixture;
}

test('malformed consumed notification drops while a valid delta and reply still pass', async () => {
  const { client, wire, notifications, warnings } = await start();
  try {
    const pending = client.request('account/rateLimits/read', {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    wire.child.stdout.write(
      '{"method":"item/agentMessage/delta","params":{"threadId":"t","turnId":"u","itemId":"m"}}\n',
    );
    wire.child.stdout.write(
      '{"method":"item/agentMessage/delta","params":{"threadId":"t","turnId":"u","itemId":"m","delta":"ok"}}\n',
    );
    wire.child.stdout.write('{"id":1,"result":{"rateLimits":{"usedPercent":25.0}}}\n');
    expect(JSON.parse(stringify_numeric_json(await pending))).toEqual({
      rateLimits: { usedPercent: 25 },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('notification did not decode');
    expect(notifications).toHaveLength(1);
  } finally {
    await client.stop();
  }
});

test('write error rejects pending and suspended writes immediately and leaves later writes certainly unwritten', async () => {
  const { client, wire } = await start();
  try {
    const first = await client.begin_request('first');
    vi.spyOn(wire.child.stdin, 'write').mockImplementation(() => true);
    const suspended = client.notify('suspended');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const first_failure = expect(first.promise).rejects.toMatchObject({
      request_may_have_been_written: true,
    });
    const suspended_failure = expect(suspended).rejects.toBeInstanceOf(CodexWireFailed);
    wire.child.stdin.emit('error', new Error('broken stdin'));
    await first_failure;
    await suspended_failure;
    await expect(client.notify('later')).rejects.toMatchObject({
      request_may_have_been_written: false,
    });
  } finally {
    await client.stop();
  }

  // Exact 50 MiB byte boundary with split UTF-8 and split newline, then prompt overflow failure,
  // unsent vs uncertain writes, single cleanup with alive or exiting child, and next-child safety.
  {
    const { client: c, wire: w, notifications: n, ended: e } = await start();
    try {
      // Valid lines at limit - 1 and exact limit, split across chunks, multi-byte UTF-8 and final newline.
      const prefix = '{"id":1,"result":{"pad":"';
      const suffix = '"}}\n';
      const payload_limit_minus_one =
        CHILD_OUTPUT_LINE_LIMIT_BYTES - 1 - Buffer.byteLength(prefix) - Buffer.byteLength('"}}');
      const r1 = c.request('boundary-minus-one');
      await new Promise<void>((resolve) => setImmediate(resolve));
      w.child.stdout.write(Buffer.from(prefix));
      w.child.stdout.write(Buffer.alloc(payload_limit_minus_one, 0x61));
      w.child.stdout.write(Buffer.from(suffix));
      expect(((await r1) as { pad: string }).pad.length).toBe(payload_limit_minus_one);

      const prefix2 = '{"id":2,"result":{"mark":"';
      const utf8 = Buffer.from('☃', 'utf8'); // 3 bytes
      const pad_exact =
        CHILD_OUTPUT_LINE_LIMIT_BYTES -
        Buffer.byteLength(prefix2) -
        utf8.length -
        Buffer.byteLength('"}}');
      const r2 = c.request('boundary-exact');
      await new Promise<void>((resolve) => setImmediate(resolve));
      w.child.stdout.write(Buffer.from(prefix2));
      w.child.stdout.write(Buffer.alloc(pad_exact, 0x62));
      w.child.stdout.write(utf8.subarray(0, 1));
      w.child.stdout.write(utf8.subarray(1));
      w.child.stdout.write(Buffer.from('"}}'));
      w.child.stdout.write(Buffer.from('\n'));
      const exact_reply = (await r2) as { mark: string };
      expect(exact_reply.mark.endsWith('☃')).toBe(true);
      expect(exact_reply.mark.length).toBe(pad_exact + 1);

      // Concurrent pending requests + blocked active write + queued unsent write + unidentified oversized notification.
      const pending_a = c.request('pending-a', {}, { timeout_seconds: 60 });
      const pending_b = c.request('pending-b', {}, { timeout_seconds: 60 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const stdin_write = vi.spyOn(w.child.stdin, 'write').mockImplementation(() => true);
      const active_write = c.request('active-write', {}, { timeout_seconds: 60 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const writes_before_queue = stdin_write.mock.calls.length;
      const queued_write = c.request('queued-write', {}, { timeout_seconds: 60 });
      const started_ms = performance.now();

      // Overflow by 1 byte on an unidentified notification split mid-UTF-8; child stays alive (no exit).
      w.owned.stop.mockImplementation(async () => {
        w.child.exitCode = 0;
        w.finish();
        w.child.stderr.end();
      });
      const notif_prefix = Buffer.from('{"method":"unidentified/huge","params":{"d":"');
      w.child.stdout.write(notif_prefix);
      w.child.stdout.write(
        Buffer.alloc(CHILD_OUTPUT_LINE_LIMIT_BYTES - notif_prefix.length - 1, 0x63),
      );
      w.child.stdout.write(utf8); // pushes line to limit + 2 bytes across multi-byte UTF-8

      const [ea, eb, eact, eq] = await Promise.all([
        pending_a.catch((err) => err),
        pending_b.catch((err) => err),
        active_write.catch((err) => err),
        queued_write.catch((err) => err),
      ]);
      expect(performance.now() - started_ms).toBeLessThan(5000);
      for (const err of [ea, eb, eact]) {
        expect(err).toBeInstanceOf(CodexOutputLineLimitExceeded);
        expect(err).toMatchObject({
          message: OUTPUT_LINE_LIMIT_REASON,
          request_may_have_been_written: true,
        });
      }
      expect(eq).toBeInstanceOf(CodexOutputLineLimitExceeded);
      expect(eq).toMatchObject({
        message: OUTPUT_LINE_LIMIT_REASON,
        request_may_have_been_written: false,
      });
      expect(stdin_write.mock.calls.length).toBe(writes_before_queue);
      await expect(c.notify('after-overflow')).rejects.toMatchObject({
        message: OUTPUT_LINE_LIMIT_REASON,
        request_may_have_been_written: false,
      });
      await vi.waitFor(() => expect(e).toEqual(['ended']));
      expect(w.owned.stop).toHaveBeenCalledTimes(1);
      expect(c.end_reason).toBe(OUTPUT_LINE_LIMIT_REASON);
      expect(c.ended_by_output_line_limit).toBe(true);
      await c.stop();
      expect(w.owned.stop).toHaveBeenCalledTimes(1);

      // Start a clean next child; stale output on the old child cannot affect it.
      const next = fake();
      vi.mocked(spawn_owned_process).mockResolvedValueOnce(next.owned as unknown as OwnedProcess);
      await c.start({
        argv: ['/synthetic/codex', 'app-server'],
        environment: {},
        working_directory: '/tmp',
      });
      w.child.stdout.emit(
        'data',
        Buffer.from(
          '{"method":"item/agentMessage/delta","params":{"threadId":"old","turnId":"old","itemId":"m","delta":"stale"}}\n',
        ),
      );
      expect(c.is_alive).toBe(true);
      expect(c.end_reason).toBeNull();
      expect(c.ended_by_output_line_limit).toBe(false);
      expect(n).toEqual([]);
      const fresh_req = await c.begin_request('after-restart');
      const fresh = c.finish_request('after-restart', fresh_req);
      next.child.stdout.write(`{"id":${fresh_req.request_id},"result":{"ok":true}}\n`);
      expect(await fresh).toEqual({ ok: true });
    } finally {
      await c.stop();
    }
  }

  // An exit during an overflow keeps the fixed reason and a complete earlier line. A failed cleanup
  // keeps the reason too, and a later stop tries it again.
  {
    const { client: c, wire: w, notifications: n, ended: e } = await start();
    w.owned.stop.mockRejectedValueOnce(new Error('cleanup failed'));
    try {
      const pending = c.request('exit-case', {}, { timeout_seconds: 60 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const complete = Buffer.from(
        '{"method":"item/agentMessage/delta","params":{"threadId":"t","turnId":"u","itemId":"m","delta":"kept"}}\n',
      );
      w.child.stdout.write(
        Buffer.concat([complete, Buffer.alloc(CHILD_OUTPUT_LINE_LIMIT_BYTES + 1, 0x78)]),
      );
      w.finish();
      w.child.stderr.end();
      await expect(pending).rejects.toMatchObject({
        message: OUTPUT_LINE_LIMIT_REASON,
        request_may_have_been_written: true,
      });
      await vi.waitFor(() => expect(e).toEqual(['ended']));
      expect(n).toHaveLength(1);
      expect(w.owned.stop).toHaveBeenCalledTimes(1);
      expect(c.end_reason).toBe(OUTPUT_LINE_LIMIT_REASON);
      await c.stop();
      expect(w.owned.stop).toHaveBeenCalledTimes(2);
    } finally {
      await c.stop();
    }
  }
});

test('a retired watcher and queued notification cannot reach a restarted wire', async () => {
  const { client, wire, notifications, ended } = await start();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let cleanup_count = 0;
  wire.owned.stop.mockImplementation(async () => {
    wire.finish();
    wire.child.stdout.end();
    wire.child.stderr.end();
    cleanup_count += 1;
    if (cleanup_count > 1) await gate;
  });
  wire.child.stdout.write(
    '{"method":"item/agentMessage/delta","params":{"threadId":"old","turnId":"old","itemId":"m","delta":"stale"}}\n',
  );
  await client.stop();
  const next = fake();
  vi.mocked(spawn_owned_process).mockResolvedValueOnce(next.owned as unknown as OwnedProcess);
  try {
    await client.start({
      argv: ['/synthetic/codex', 'app-server'],
      environment: {},
      working_directory: '/tmp',
    });
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ended).toEqual([]);
    expect(notifications).toEqual([]);
    const response = client.request('fresh');
    await new Promise<void>((resolve) => setImmediate(resolve));
    next.child.stdout.write('{"id":1,"result":{"ok":true}}\n');
    expect(await response).toEqual({ ok: true });
    expect(client.is_alive).toBe(true);
  } finally {
    release();
    await client.stop();
  }
});

test('shutdown joins a pending version probe and prevents a later app-server launch', async () => {
  let probe_signal: AbortSignal | undefined;
  vi.mocked(ensure_cli_compatible).mockImplementationOnce(
    (_backend, _executable, options) =>
      new Promise((_resolve, reject) => {
        probe_signal = options!.signal!;
        probe_signal.addEventListener('abort', () =>
          reject(new Error('Cannot read the Codex version at /synthetic/codex.')),
        );
      }),
  );
  const client = new CodexAppServerClient({
    child_processes: new ChildProcesses(),
    description: 'pending-version',
    handler: {
      async on_notification() {},
      async on_server_request() {},
      async on_child_ended() {},
    },
  });
  const spawn_count = vi.mocked(spawn_owned_process).mock.calls.length;
  const starting = client.start({
    argv: ['/synthetic/codex', 'app-server'],
    environment: {},
    working_directory: '/tmp',
  });
  const refused = expect(starting).rejects.toThrow('the codex child stopped during startup');
  await new Promise<void>((resolve) => setImmediate(resolve));
  await client.stop();
  await refused;
  expect(probe_signal?.aborted).toBe(true);
  expect(vi.mocked(spawn_owned_process).mock.calls.length - spawn_count).toBe(0);
  expect(client.is_alive).toBe(false);
});

test('the first start in a folder goes alone until it answers, also after one that failed', async () => {
  const environment = { CODEX_HOME: '/synthetic/first-start' };
  const fixtures = [client_fixture(), client_fixture(), client_fixture()];
  const starts = fixtures.map(({ client, launch_options }) =>
    client.start({ ...launch_options, environment }),
  );
  const spawned = () => vi.mocked(spawn_owned_process).mock.calls.length;
  const before = spawned();
  await starts[0];
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(spawned() - before).toBe(1);
  await fixtures[0]!.client.stop();
  await starts[1];
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(spawned() - before).toBe(2);
  const answer = fixtures[1]!.client.request('initialize');
  await new Promise<void>((resolve) => setImmediate(resolve));
  fixtures[1]!.wire.child.stdout.write('{"id":1,"result":{}}\n');
  await answer;
  await starts[2];
  expect(spawned() - before).toBe(3);
  await Promise.all(fixtures.map(({ client }) => client.stop()));

  vi.useFakeTimers();
  try {
    await enter_first_start('silent');
    const stop = new AbortController();
    const stopped = expect(enter_first_start('silent', stop.signal)).rejects.toThrow('stopped');
    const next = enter_first_start('silent');
    stop.abort(new Error('stopped'));
    await stopped;
    await vi.advanceTimersByTimeAsync(60_000);
    (await next)(true);
  } finally {
    vi.useRealTimers();
  }
});

test('an initialize reply can report a different CLI version', async () => {
  const { client, wire } = await start();
  try {
    const old = client.request('initialize', {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    wire.child.stdout.write(
      '{"id":1,"result":{"userAgent":"panels/0.100.0 (Debian 13.0.0; x86_64) unknown"}}\n',
    );
    expect(await old).toMatchObject({ userAgent: expect.stringContaining('panels/') });
    const current = client.request('initialize', {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    wire.child.stdout.write('{"id":2,"result":{"userAgent":"panels/0.167.2 (Linux)"}}\n');
    expect(await current).toEqual({ userAgent: 'panels/0.167.2 (Linux)' });
  } finally {
    await client.stop();
  }
});

test('an already aborted request writes nothing and preserves its child', async () => {
  const { client, wire } = await start();
  const write = vi.spyOn(wire.child.stdin, 'write');
  const abort = new AbortController();
  const reason = new Error('canceled before write');
  abort.abort(reason);
  try {
    await expect(client.request('usage', {}, { signal: abort.signal })).rejects.toBe(reason);
    expect(write).not.toHaveBeenCalled();
    expect(wire.owned.stop).not.toHaveBeenCalled();
    expect(client.is_alive).toBe(true);
  } finally {
    await client.stop();
  }
});

test('abort releases a blocked write without canceling a queued independent request', async () => {
  const { client, wire } = await start();
  const write = vi.spyOn(wire.child.stdin, 'write').mockImplementationOnce(() => true);
  const abort = new AbortController();
  const blocked = client.request('blocked', {}, { signal: abort.signal });
  const reason = new Error('canceled blocked write');
  const refused = expect(blocked).rejects.toBe(reason);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const queued = client.request('queued');
    abort.abort(reason);
    await refused;
    await new Promise<void>((resolve) => setImmediate(resolve));
    wire.child.stdout.write('{"id":2,"result":{"ok":true}}\n');
    expect(await queued).toEqual({ ok: true });
    expect(write).toHaveBeenCalledTimes(2);
    expect(wire.owned.stop).not.toHaveBeenCalled();
    expect(client.is_alive).toBe(true);
  } finally {
    await client.stop();
  }
});

test('deadline poisons future writes while a previously written request can still receive its answer', async () => {
  const { client, wire } = await start();
  try {
    const independent = await client.begin_request('independent');
    vi.spyOn(wire.child.stdin, 'write').mockImplementationOnce(() => true);
    await expect(client.request('blocked', {}, { timeout_seconds: 0.01 })).rejects.toMatchObject({
      request_may_have_been_written: true,
      message: 'blocked was not answered',
    });
    wire.child.stdout.write('{"id":1,"result":{"survived":true}}\n');
    expect(await client.finish_request('independent', independent)).toEqual({ survived: true });
    await expect(client.notify('future')).rejects.toMatchObject({
      request_may_have_been_written: false,
    });
    expect(wire.owned.stop).not.toHaveBeenCalled();
    expect(wire.child.exitCode).toBeNull();
  } finally {
    await client.stop();
  }
});

test('a natural exit permits a new start without an explicit stop', async () => {
  const { client, wire, ended } = await start();
  wire.child.stdout.end();
  wire.child.stderr.end();
  wire.finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const next = fake();
  vi.mocked(spawn_owned_process).mockResolvedValueOnce(next.owned as unknown as OwnedProcess);
  try {
    await client.start({
      argv: ['/synthetic/codex', 'app-server'],
      environment: {},
      working_directory: '/tmp',
    });
    expect(ended).toEqual(['ended']);
    const answer = client.request('restarted');
    await new Promise<void>((resolve) => setImmediate(resolve));
    next.child.stdout.write('{"id":1,"result":{"restarted":true}}\n');
    expect(await answer).toEqual({ restarted: true });
  } finally {
    await client.stop();
  }
});

async function supervised_client() {
  vi.mocked(spawn_owned_process).mockReset();
  const wire = fake();
  const { identity, order, result, supervisor, scratch, runtime } = worker_supervision_fixture(
    wire.child.pid,
  );
  result.complete = false;
  vi.spyOn(WorkerSupervisor, 'create').mockResolvedValue(supervisor as unknown as WorkerSupervisor);
  vi.spyOn(WorkerScratch, 'create').mockResolvedValue(scratch as unknown as WorkerScratch);
  const { client, launch_options, wire_spawned } = client_fixture(runtime, wire);
  wire_spawned.mockImplementation(() => {
    order.push('spawn');
  });
  const options = {
    ...launch_options,
    environment: {},
    working_directory: '/private',
    conversation_id: 'synthetic-conversation',
    worker_ticket_id: 't_synthetic',
    supervision_reporter: vi.fn(async () => {
      order.push('report');
    }),
    custody_reporter: vi.fn(async () => {
      order.push('custody');
    }),
  };
  return {
    client,
    options,
    supervisor,
    scratch,
    wire,
    order,
    identity,
    prove: () => {
      result.complete = true;
    },
  };
}

test('explicit Worker admission reports custody before success and retains incomplete cleanup through retry', async () => {
  const f = await supervised_client();
  const removal = Promise.withResolvers<void>();
  const native_settled = Promise.withResolvers<void>();
  const metadata_entered = Promise.withResolvers<void>();
  const metadata_released = Promise.withResolvers<void>();
  f.supervisor.shutdown_settled = native_settled.promise;
  const deadline = performance.now() / 1000 + 5;
  try {
    await f.client.start(f.options);
    expect(f.order).toEqual(['report', 'spawn', 'spawned', 'started', 'custody']);
    expect(await f.client.local_child_identity()).toEqual(f.identity);
    expect(f.options.custody_reporter).toHaveBeenCalledWith(f.identity);
    await expect(f.client.stop({ deadline })).rejects.toThrow('cleanup remains unproven');
    expect(f.supervisor.stop.mock.calls[0][1]).toEqual({ deadline });
    let physically_settled = false;
    const settling = f.client.settled().then(() => {
      physically_settled = true;
    });
    await Promise.resolve();
    expect(physically_settled).toBe(false);
    native_settled.resolve();
    await Promise.resolve();
    expect(physically_settled).toBe(false);
    expect(f.scratch.close).not.toHaveBeenCalled();
    await expect(f.client.start(f.options)).rejects.toThrow('cleanup handles');
    f.prove();
    f.wire.owned.stop.mockImplementation(async () => {
      f.wire.finish();
    });
    const entered = Promise.withResolvers<void>();
    f.scratch.close.mockImplementation(async () => {
      entered.resolve();
      await removal.promise;
    });
    let stopped = false;
    const stopping = f.client.stop({ deadline }).then(() => {
      stopped = true;
    });
    await entered.promise;
    expect(stopped).toBe(false);
    await expect(f.client.start(f.options)).rejects.toThrow('cleanup handles');
    removal.resolve();
    await stopping;
    expect(f.wire.owned.stop).toHaveBeenCalledWith({ deadline });
    expect(physically_settled).toBe(false);
    f.supervisor.stop.mockImplementationOnce(async () => {
      metadata_entered.resolve();
      await metadata_released.promise;
      return { complete: true, reason: 'complete', scope: 'synthetic' };
    });
    f.wire.child.stdout.end();
    f.wire.child.stderr.end();
    await metadata_entered.promise;
    expect(physically_settled).toBe(false);
    metadata_released.resolve();
    await settling;
    expect(physically_settled).toBe(true);
  } finally {
    native_settled.resolve();
    removal.resolve();
    metadata_released.resolve();
    f.wire.child.stdout.end();
    f.wire.child.stderr.end();
    f.prove();
    await f.client.stop();
    await f.client.settled();
  }
});

test('failed Worker registration retains its native handle and scratch until cleanup is proven', async () => {
  const f = await supervised_client();
  f.supervisor.started.mockRejectedValueOnce(new Error('registration refused'));
  try {
    await expect(f.client.start(f.options)).rejects.toThrow('cleanup remains unproven');
    expect(f.scratch.close).not.toHaveBeenCalled();
    expect(f.options.custody_reporter).not.toHaveBeenCalled();
    expect(await f.client.local_child_identity()).toEqual(f.identity);
  } finally {
    f.prove();
    await f.client.stop();
  }
});

test('a conversation launch without supervision never starts even a version probe', async () => {
  vi.mocked(spawn_owned_process).mockReset();
  vi.mocked(ensure_cli_compatible).mockClear();
  const client = new CodexAppServerClient({
    child_processes: new ChildProcesses(),
    description: 'missing-runtime',
    handler: {
      async on_notification() {},
      async on_server_request() {},
      async on_child_ended() {},
    },
  });
  await expect(
    client.start({
      argv: ['/synthetic/codex'],
      environment: {},
      working_directory: '/private',
      conversation_id: 'synthetic-conversation',
    }),
  ).rejects.toThrow('supervision is unavailable');
  expect(ensure_cli_compatible).not.toHaveBeenCalled();
  expect(spawn_owned_process).not.toHaveBeenCalled();
});

// Risk: a Mac runner sink has only `report`, and its launch must still start.
test('a supervised launch whose sink has no reporters still starts under supervision', async () => {
  const f = await supervised_client();
  const { supervision_reporter: _record, custody_reporter: _custody, ...options } = f.options;
  try {
    await f.client.start(options);
    expect(f.order).toEqual(['spawn', 'spawned', 'started']);
    expect(spawn_owned_process).toHaveBeenCalledWith(
      ['/synthetic/bootstrap', '/synthetic/codex', 'app-server'],
      expect.anything(),
    );
    expect(await f.client.local_child_identity()).toEqual(f.identity);
  } finally {
    f.prove();
    await f.client.stop();
  }
});

// Risk: a non-Worker launch escapes custody or takes the Worker settings.
test('a Chief launch is supervised by its conversation, never by an inherited Ticket', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'codex-chief-'));
  const child_processes = new ChildProcesses();
  const runtime = uncontained_worker_supervision(new OneShotChildren(child_processes));
  const real_spawn = (
    await vi.importActual<typeof import('../../../lifecycle/owned_processes.ts')>(
      '../../../lifecycle/owned_processes.ts',
    )
  ).spawn_owned_process;
  const scratch = vi.spyOn(WorkerScratch, 'create');
  const order: string[] = [];
  let record_path = '';
  vi.mocked(spawn_owned_process).mockReset();
  vi.mocked(spawn_owned_process).mockImplementationOnce((...input) => {
    order.push('spawn');
    return real_spawn(...input);
  });
  const client = new CodexAppServerClient({
    child_processes,
    worker_supervision: runtime,
    description: 'chief',
    handler: {
      async on_notification() {},
      async on_server_request() {},
      async on_child_ended() {},
    },
  });
  try {
    await client.start({
      argv: [process.execPath, '-e', 'process.stdin.resume()'],
      environment: {
        REGULAR_STAFF_ACTOR: 'chief',
        REGULAR_STAFF_TICKET_ID: 'inherited-worker',
        REGULAR_STAFF_WORKER_PROCESS_ROOT: join(folder, 'records'),
      },
      working_directory: folder,
      conversation_id: 'chief-conversation',
      worker_ticket_id: null,
      supervision_reporter: async (path) => {
        order.push('record');
        record_path = path;
        expect(await records.read(path)).toMatchObject({
          ticket_id: '',
          conversation_id: 'chief-conversation',
          worker_priority: false,
        });
      },
      custody_reporter: async (identity) => {
        order.push('custody');
        expect(identity.supervision_record).toBe(record_path);
      },
    });
    expect(order).toEqual(['record', 'spawn', 'custody']);
    expect(scratch).not.toHaveBeenCalled();
  } finally {
    await client.stop();
    await runtime.close();
    await rm(folder, { recursive: true, force: true });
  }
});
