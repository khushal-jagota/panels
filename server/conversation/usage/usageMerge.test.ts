import { expect, test } from 'vitest';
import type { Machine } from '../../machines/contracts.ts';
import type { UsageBucket, UsageDay, UsageProviderKind, UsageSummary } from './contracts.ts';
import { RECORDED_WINDOW_FRESH_MS } from './configuration.ts';
import { RecordedUsageWindows } from './recorded_windows.ts';
import { mergeUsageSummaries, type MachineUsage } from './usageMerge.ts';

function bucket(provider: UsageProviderKind, costUsd: number): UsageBucket {
  return {
    day: '2026-08-07' as UsageDay,
    provider,
    model: `${provider}-model`,
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd,
    cacheSavingsUsd: 0,
    costSource: 'modelPriced',
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
  };
}

function machine(
  machineId: string,
  hostId: string,
  costUsd: number,
  distinctSessions: number,
  isHome = false,
): MachineUsage {
  const summary: UsageSummary = {
    contractVersion: 5,
    readAt: `2026-08-07T00:0${costUsd % 10}:00.000Z`,
    timeZone: 'UTC',
    sinceDay: '2026-08-01' as UsageDay,
    untilDay: '2026-08-31' as UsageDay,
    buckets: [bucket('claude', costUsd)],
    sources: [
      {
        fingerprint: {
          hostId,
          provider: 'claude',
          resolvedHomePath: '/home/me/.claude',
          volumeId: `vol-${hostId}`,
        },
        status: 'ok',
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions,
        message: null,
      },
    ],
    pricing: { status: 'fresh', source: machineId, fetchedAt: null, knownModels: 10 },
    scanDurationMs: costUsd,
  };
  return { machineId, name: `Machine ${machineId}`, isHome, summary };
}

const cost = (buckets: readonly UsageBucket[]) =>
  buckets.reduce((sum, { costUsd }) => sum + costUsd, 0);

test('adds machines that read different folders, and names the machine of each source', () => {
  const merged = mergeUsageSummaries([machine('b', 'mac', 3, 2), machine('a', 'vps', 5, 4, true)])!;
  expect(cost(merged.buckets)).toBe(8);
  expect(merged.sources.map((source) => [source.machineName, source.distinctSessions])).toEqual([
    ['Machine a', 4],
    ['Machine b', 2],
  ]);
  expect(merged.pricing.source).toBe('a');
  expect(merged.readAt).toBe('2026-08-07T00:03:00.000Z');
  expect(merged.scanDurationMs).toBe(5);
});

test('counts a folder that two machines report once, for the first machine id', () => {
  const merged = mergeUsageSummaries([machine('b', 'vps', 3, 2), machine('a', 'vps', 5, 4, true)])!;
  expect(cost(merged.buckets)).toBe(5);
  expect(merged.sources.map((source) => source.machineId)).toEqual(['a']);
});

// Risk: a page waits for a slow machine, or its totals leave a machine out without a word.
// The old page had both silent cases: a machine that still reads, and a home whose read fails.
test('shows each machine as it lands, and names every machine that the totals leave out', async () => {
  let now = 0;
  const windows = new RecordedUsageWindows(() => now);
  const machines = [
    { machine_id: 'z-home', name: 'Home', is_home: true },
    { machine_id: 'mac', name: 'Mac', is_home: false },
  ] as Machine[];
  const answers = new Map<string, PromiseWithResolvers<UsageSummary>>();
  let announced = 0;
  const ask = (refresh: boolean) =>
    windows.ask(
      'w',
      machines.map(({ machine_id }) => machine_id),
      {
        refresh,
        read: (id) => {
          const answer = Promise.withResolvers<UsageSummary>();
          answers.set(id, answer);
          return answer.promise;
        },
        announce: () => void announced++,
      },
    );
  const states = () =>
    windows.view('w', machines).machines.map(({ state, checking }) => [state, checking]);
  const notices = () => windows.view('w', machines).machines.map(({ notice }) => notice);
  const landed = () => new Promise(setImmediate);

  expect(windows.view('w', machines).held).toBe(false);
  const first = ask(false);
  expect(windows.view('w', machines).summary).toBeNull();
  answers.get('z-home')!.resolve(machine('z-home', 'vps', 5, 4, true).summary);
  await landed();
  expect(cost(windows.view('w', machines).summary!.buckets)).toBe(5);
  expect(states()).toEqual([
    ['included', false],
    ['reading', true],
  ]);
  expect(notices()[1]).toBe(
    'Mac is not in these totals yet. Its usage is still being read. A first read can take several minutes.',
  );

  // Refresh reads the home again. The slow machine is not asked twice.
  const slow = answers.get('mac');
  const second = ask(true);
  expect(answers.get('mac')).toBe(slow);
  answers.get('z-home')!.reject(new Error('The scan failed.'));
  const before = [announced, windows.revision('w')];
  slow!.resolve(machine('mac', 'mac', 3, 2).summary);
  await Promise.all([first, second]);
  expect(announced).toBeGreaterThan(before[0]!);
  expect(windows.revision('w')).toBeGreaterThan(before[1]!);
  expect(cost(windows.view('w', machines).summary!.buckets)).toBe(8);
  expect(notices()).toEqual([
    'Home could not refresh. The scan failed. Showing its saved totals.',
    null,
  ]);

  // Opening the window again soon asks only the machine that failed. Later it asks everybody.
  answers.clear();
  const third = ask(false);
  expect([...answers.keys()]).toEqual(['z-home']);
  answers.get('z-home')!.resolve(machine('z-home', 'vps', 5, 4, true).summary);
  await third;
  answers.clear();
  now = RECORDED_WINDOW_FRESH_MS;
  void ask(false);
  expect([...answers.keys()]).toEqual(['z-home', 'mac']);

  // A home that never answered this window is named too.
  const failed = windows.ask('other', ['z-home', 'mac'], {
    refresh: false,
    read: async (id) => {
      if (id === 'z-home') throw new Error('The scan failed.');
      return machine('mac', 'mac', 3, 2).summary;
    },
    announce: () => {},
  });
  await failed;
  const view = windows.view('other', machines);
  expect(cost(view.summary!.buckets)).toBe(3);
  expect(view.machines[0]).toMatchObject({
    state: 'missing',
    reason: 'The scan failed.',
    notice: 'Home is not in these totals. The scan failed.',
  });
});
