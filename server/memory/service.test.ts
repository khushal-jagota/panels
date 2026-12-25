import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { CHIEF } from '../core/contracts.ts';
import type { MemoryActivity, MemoryChoices, Talk } from './contracts.ts';
import { MemoryFolder } from './folder.ts';
import { MemoryService, type MemoryServiceOptions } from './service.ts';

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
    await memory.change({
      enabled: true,
      only_my_taste: false,
      backend_key: 'first',
      small_model: null,
      middle_model: null,
      days_between_nights: 2,
      time_zone: 'UTC',
      brings_at_start: true,
      brings_with_messages: true,
    });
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

// Risk: a switch does not hold, or a memory that hangs holds the message of the User.
test('the two switches hold, and a memory that hangs holds no message', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  let activity: MemoryActivity = 'on';
  let hangs = false;
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      bring: (_talk: Talk, with_cards: boolean, limit: AbortSignal) =>
        hangs
          ? new Promise((_, reject) => limit.addEventListener('abort', () => reject(limit.reason)))
          : Promise.resolve({ pages: 1, text: with_cards ? 'cards' : 'pages' }),
    },
  } as unknown as MemoryServiceOptions);
  const brings = (moment: Talk['moment']) =>
    memory
      .bring(CHIEF, { conversation_id: 'c', moment, turns: [], brought: [] })
      .then((brought) => brought?.text ?? null);
  const all = () => Promise.all([brings('start'), brings('after_compaction'), brings('message')]);
  const saved = {
    enabled: true,
    only_my_taste: false,
    backend_key: null,
    small_model: null,
    middle_model: null,
    days_between_nights: 1,
    time_zone: 'UTC',
  } as const;
  const choose = (change: Partial<MemoryChoices>) =>
    folder.write_choices({ ...saved, ...change } as MemoryChoices);
  try {
    // Saved before the switches were there.
    choose({});
    expect(await all()).toEqual(['cards', 'cards', 'pages']);
    choose({ brings_at_start: false });
    expect(await all()).toEqual(['pages', 'pages', 'pages']);
    choose({ brings_with_messages: false });
    expect(await all()).toEqual(['cards', 'cards', null]);
    choose({ enabled: false });
    expect(await all()).toEqual([null, null, null]);
    choose({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    hangs = true;
    const began = performance.now();
    expect(await brings('message')).toBeNull();
    expect(performance.now() - began).toBeLessThan(1400);
    activity = 'starting';
    expect(await all()).toEqual([null, null, null]);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});
