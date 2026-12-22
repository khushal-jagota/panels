import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { MachineFailures, note_failed_start } from './failures.ts';
import { MACHINE_RUNTIME_UPDATE_EXIT_CODE } from '../configuration.ts';
import type { FailureRecord } from '../../../failure_records/contracts.ts';

// The outbox tests do not exercise this independent queue. Use real disk and a controlled HTTP reply.
test('a stalled report survives an update and a bad record cannot block newer failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'machine-failures-'));
  const file = join(root, 'failure-records.json');
  const snapshot = async () => JSON.parse(await readFile(file, 'utf8'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const stalled = Promise.withResolvers<number>();
  const send = vi.fn(async (_body: Buffer) => stalled.promise);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  try {
    await writeFile(file, '{broken');
    const before = new MachineFailures(root, send);
    await before.start();
    for (let i = 0; i < 206; i++) before.report('command_failed', 'test ' + i);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    before.report('command_failed', 'test 12');
    before.stop(MACHINE_RUNTIME_UPDATE_EXIT_CODE);
    await expect.poll(async () => (await snapshot()).stopped).toBe(true);
    const saved = (await snapshot()).entries;
    expect(saved).toHaveLength(200);
    expect(saved[0].reason).toBe('test 7');
    expect(saved.at(-1).reason).toBe('Planned update');
    stalled.resolve(503);

    const accepted: FailureRecord[] = [];
    const replies = [404, 503, 400, 413, 422];
    const retry = vi.fn(async (body: Buffer) => {
      const events: FailureRecord[] = JSON.parse(body.toString()).events;
      const status = replies.shift();
      if (status) return status;
      if (events.some((e) => e.reason === 'test 8')) return 422;
      accepted.push(...events);
      return 200;
    });
    const after = new MachineFailures(root, retry);
    await after.start();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(retry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(retry).toHaveBeenCalledTimes(2);
    expect(retry.mock.calls[0]![0]).toEqual(retry.mock.calls[1]![0]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(accepted).toHaveLength(199);
    expect(accepted.find((e) => e.reason === 'test 12')?.count).toBe(2);
    expect(accepted.some((e) => e.reason === 'test 8')).toBe(false);
    expect(accepted.at(-1)?.reason).toBe('Restart after planned update');
    after.stop(0);
    await expect
      .poll(async () => (await snapshot()).entries.at(-1).reason)
      .toBe('Orderly shutdown requested');

    note_failed_start(root);
    await expect.poll(() => readFile(join(root, 'failed-service-start'), 'utf8')).toBe('');
    const next = new MachineFailures(root, retry);
    await next.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(accepted.slice(-2).map((e) => e.reason)).toEqual([
      'Service startup failed. Cause unknown',
      'Restart after failed startup',
    ]);
    next.stop(1, true);
    await expect
      .poll(async () => (await snapshot()).entries.at(-1).reason)
      .toMatch(/startup failed/);
  } finally {
    vi.useRealTimers();
    warn.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
