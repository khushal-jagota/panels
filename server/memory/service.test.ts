import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { MemoryActivity, MemoryProblem } from './contracts.ts';
import { MemoryFolder } from './folder.ts';
import { MemoryService, type MemoryServiceOptions, type WantedChoices } from './service.ts';

const CHOICES: WantedChoices = {
  enabled: true,
  only_my_taste: false,
  notes_model: { backend_key: 'first', model_id: null },
  memory_model: { backend_key: 'first', model_id: null },
  days_between_nights: 2,
  time_zone: 'UTC',
  setup_step: null,
};
// Risk: the night starts while agents work, never starts, or starts without a model.
test('the night waits for a quiet moment until five, and for the models', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  vi.useFakeTimers();
  let now = '2026-03-01T12:00:00Z';
  let agents_work = true;
  let has_models = true;
  let activity: MemoryActivity = 'off';
  const night = vi.fn(async () => ({ completed: true, healthy: true }));
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      run: async () => void (activity = 'on'),
      stop: async () => void (activity = 'off'),
      night,
    },
    agents: {
      options: async () => [{ backend_key: 'first' }],
      models: async () => ({ models: has_models ? {} : null, problem: null }),
      start: async () => ({ address: '', key: '' }),
      stop: async () => {},
    },
    search: { refused: false, stop: async () => {} },
    agents_work: () => agents_work,
    now: () => new Date(now),
    announce: () => {},
  } as unknown as MemoryServiceOptions);
  const nights_at = async (time: string) => {
    now = time;
    await vi.advanceTimersByTimeAsync(60_000);
    await memory.settled();
    return night.mock.calls.length;
  };
  try {
    memory.start();
    await memory.change(CHOICES);
    expect(await nights_at('2026-03-01T23:00:00Z')).toBe(0);
    expect(await nights_at('2026-03-02T04:59:00Z')).toBe(0);
    expect(await nights_at('2026-03-02T05:00:00Z')).toBe(1);
    agents_work = false;
    expect(folder.read_state()?.next_night).toBe('2026-03-04');
    expect(await nights_at('2026-03-04T00:59:00Z')).toBe(1);
    has_models = false;
    expect(await nights_at('2026-03-04T01:00:00Z')).toBe(1);
    has_models = true;
    // The first check finds the models, and the next one starts the night.
    await nights_at('2026-03-04T01:01:00Z');
    expect(await nights_at('2026-03-04T01:02:00Z')).toBe(2);
  } finally {
    vi.useRealTimers();
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
});

// Risk: the memory reads before the person turns it on, or a failed setup hides its cause or stays on.
// Risk: a key that the service refuses is saved, so the person sees the fault much later or never.
test('the setup starts nothing before the last step, and a failed one names the agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  let activity: MemoryActivity = 'off';
  let problem: MemoryProblem | null = { kind: 'did_not_answer', agent_label: 'First' };
  const run = vi.fn(async () => void (activity = 'on'));
  const agents_start = vi.fn(async () => ({ address: '', key: '' }));
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      run,
      stop: async () => void (activity = 'off'),
    },
    agents: {
      options: async () => [{ backend_key: 'first' }],
      models: async () => ({ models: {}, problem: null }),
      check: async () => problem,
      start: agents_start,
      stop: async () => {},
    },
    search: {
      refused: false,
      check: async ({ key }: { key: string }) => {
        if (key === 'wrong') throw new Error('refused');
      },
      start: async () => ({ service: 'voyage', key: 'pass', address: '' }),
      stop: async () => {},
    },
    agents_work: () => true,
    now: () => new Date(),
    announce: () => {},
  } as unknown as MemoryServiceOptions);
  const change = async (...change: Parameters<MemoryService['change']>) => {
    await memory.change(...change);
    await memory.settled();
    return memory.view();
  };
  try {
    const half = { ...CHOICES, enabled: false, memory_model: null, setup_step: 'search' } as const;
    memory.start();
    await change(half);
    await expect(
      change({ ...half, setup_step: 'on' }, { service: 'openai', key: 'wrong' }),
    ).rejects.toThrow();
    expect(folder.read_choices()).toEqual(half);
    expect(await change(half, { service: 'openai', key: 'good' })).toMatchObject({
      search_service: 'openai',
      problem: null,
    });
    const on = { ...CHOICES, setup_step: 'on' } as const;
    expect(await change(on)).toMatchObject({
      choices: { enabled: false, setup_step: 'on' },
      problem,
    });
    expect((await change(half)).problem).toBe(null);
    expect(run).not.toHaveBeenCalled();
    expect(agents_start).not.toHaveBeenCalled();
    problem = null;
    expect(await change(on)).toMatchObject({
      activity: 'on',
      choices: { enabled: true, setup_step: null },
      problem: null,
    });
  } finally {
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
});

// Risk: the backup keeps an old copy, or a restored copy does not load, and nobody is told.
test('the page names the day of a copy that is old or does not load, also when the memory is off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const copied_at = '2026-03-01T12:00:00.000Z';
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      activity: 'off',
      run: () => Promise.reject(new Error('GBrain refuses the copy')),
      stop: async () => {},
    },
    agents: {
      options: async () => [{ backend_key: 'first' }],
      models: async () => ({ models: {}, problem: null }),
      start: async () => ({ address: '', key: '' }),
      stop: async () => {},
    },
    search: { refused: false, stop: async () => {} },
    agents_work: () => false,
    now: () => new Date(),
    announce: () => {},
  } as unknown as MemoryServiceOptions);
  const choices = { ...CHOICES, enabled: false };
  const problem = async () => (await memory.view()).problem;
  try {
    await memory.change(choices);
    expect(await problem()).toBeNull();
    writeFileSync(folder.copy_failed_mark, '');
    expect(await problem()).toEqual({ kind: 'old_copy', copied_at: null });
    mkdirSync(folder.copy);
    writeFileSync(
      join(folder.copy, 'version.json'),
      JSON.stringify({ gbrain_version: '1', copied_at }),
    );
    expect(await problem()).toEqual({ kind: 'old_copy', copied_at });
    writeFileSync(folder.load_copy_mark, '');
    await memory.change({ ...choices, enabled: true });
    await memory.settled();
    expect(await problem()).toEqual({ kind: 'did_not_start', copied_at });
  } finally {
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
});
