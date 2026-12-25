import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { StayAwake, stay_awake_command_path } from './stay_awake.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test('a computer is held awake for work, and for output only while the home answers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stay-awake-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const pid_file = join(root, 'pid');
  await writeFile(
    stay_awake_command_path(root),
    JSON.stringify(['sh', '-c', 'echo $$ > "$0"; exec sleep 60', pid_file]),
  );
  const now = { works: true, sends: true, home_answers: false };
  const can_sleep_now = vi.fn();
  const stay_awake = new StayAwake({
    root,
    child_processes: new ChildProcesses(),
    works: () => now.works,
    sends: () => now.sends,
    home_answers: () => now.home_answers,
    can_sleep_now,
  });
  cleanups.push(() => stay_awake.stop({ deadline: performance.now() / 1000 + 5 }));
  await stay_awake.start();
  const pid = await vi.waitFor(async () => {
    const value = Number(await readFile(pid_file, 'utf8'));
    expect(value).toBeGreaterThan(0);
    return value;
  });
  now.works = false;
  await vi.waitFor(() => expect(runs(pid)).toBe(false), { timeout: 4_000 });
  expect(stay_awake.can_sleep()).toBe(false);
  expect(can_sleep_now).not.toHaveBeenCalled();
  now.sends = false;
  await vi.waitFor(() => expect(can_sleep_now).toHaveBeenCalledOnce(), { timeout: 4_000 });
  expect(stay_awake.can_sleep()).toBe(true);
}, 15_000);
