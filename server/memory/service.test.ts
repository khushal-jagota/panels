import { readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi, type Mock } from 'vitest';
import { CHIEF } from '../core/contracts.ts';
import { AgentAnswerRefused } from '../drivers/core/question.ts';
import type { MemoryActivity, MemoryChoices, MemoryProblem, Talk } from './contracts.ts';
import { SilentModel, type BrainSettings } from './brain/brain.ts';
import { DiskIsFull, ProgramsAreDamaged, ProgramsDidNotCome } from './brain/programs.ts';
import { TooLittleRam } from './brain/ram.ts';
import { MemoryFolder } from './folder.ts';
import { clean_write } from './secrets.ts';
import { MemoryService, type MemoryServiceOptions, type WantedChoices } from './service.ts';

const CHOICES: WantedChoices = {
  enabled: true,
  only_my_taste: false,
  notes_model: { backend_key: 'first', account_id: 'first', model_id: null },
  memory_model: { backend_key: 'first', account_id: 'first', model_id: null },
  days_between_nights: 2,
  time_zone: 'UTC',
  setup_step: null,
  brings_at_start: true,
  brings_with_messages: true,
  suggests_claims: false,
  publish_skills: true,
  publish_advisor: true,
  saves_during_chat: false,
};
// Risk: the night starts while agents work, never starts, or starts without a model.
// Risk: claims stay in Review after the switch is off, or a failed answer loses its claim.
// Risk: a change waits until many claims are read, or that read brings judged claims back.
test('the night waits for a quiet moment until five, and for the models', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  vi.useFakeTimers();
  let now = '2026-03-01T12:00:00Z';
  let agents_work = true;
  let has_models = true;
  let activity: MemoryActivity = 'off';
  const synced = vi.fn(async () => {});
  const night = vi.fn(async () => ({ completed: true, healthy: true }));
  const save_waiting_claims = vi.fn();
  const found = [7, 8].map((id) => ({ id, text: `Claim ${id}` }));
  let claims_read = Promise.resolve(found);
  const run = vi.fn(async () => void (activity = 'on'));
  let waits_for_room = false;
  let rooms = 0;
  const agents = {
    times_used_up: 0,
    waits_for_room: async () => waits_for_room,
    in_use: () => String(rooms),
    options: async () => [
      { backend_key: 'first', accounts: [{ account_id: 'first', is_default: true }] },
    ],
    models: async () => ({ models: has_models ? {} : null, problem: null }),
    start: async () => ({ address: '', key: '' }),
    stop: async () => {},
  };
  const announce = vi.fn();
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      check_room: async () => {},
      run,
      stop: async () => void (activity = 'off'),
      try_again: async () => {},
      night,
      read: synced,
      is_archived: () => false,
      claims: () => claims_read,
      judge: async ({ id }: { id: number }) => {
        if (id === 8) throw new Error('no answer');
        return true;
      },
    },
    agents,
    search: { refused: false, stop: async () => {} },
    mac: { close: () => {} },
    agents_work: () => agents_work,
    works_without: () => false,
    now: () => new Date(now),
    announce,
    save_waiting_claims,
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
    // GBrain can call a night complete although no part of it got an answer.
    night.mockImplementationOnce(async () => {
      agents.times_used_up++;
      waits_for_room = true;
      return { completed: true, healthy: true };
    });
    expect(await nights_at('2026-03-06T02:00:00Z')).toBe(3);
    expect(folder.read_state()).toMatchObject({
      last_night: { completed: false },
      next_night: '2026-03-07',
    });
    // The next check finds out that the account is used up.
    expect(await nights_at('2026-03-06T02:01:00Z')).toBe(3);
    for (const day of ['07', '08', '09'])
      expect(await nights_at(`2026-03-${day}T05:00:00Z`)).toBe(3);
    waits_for_room = false;
    rooms++;
    announce.mockClear();
    await nights_at('2026-03-09T06:00:00Z');
    expect(announce).toHaveBeenCalled();
    memory.agents_changed();
    await memory.settled();
    expect(night).toHaveBeenCalledTimes(4);
    expect(folder.read_state()).toMatchObject({
      last_night: { completed: true },
      next_night: '2026-03-11',
    });
    expect(save_waiting_claims).not.toHaveBeenCalled();
    await memory.change({ suggests_claims: true });
    await memory.settled();
    expect(save_waiting_claims).toHaveBeenLastCalledWith(
      found.map((claim) => ({ ...claim, problem: null })),
    );
    await check_meetings(memory, folder, synced);
    const source = memory.reading()!;
    memory.importing = true;
    memory.import_read_only = true;
    expect(memory.reading()).toBeNull();
    await expect(source.read({ id: 'mail', from: { pages: [] } })).rejects.toThrow('past work');
    expect(() => memory.judge([7], true)).toThrow('past work');
    expect(memory.claims().map((claim) => claim.id)).toEqual([7, 8]);
    memory.import_read_only = false;
    memory.importing = false;
    let end_read = () => {};
    claims_read = new Promise((resolve) => (end_read = () => resolve(found)));
    run.mockClear();
    await memory.change({ time_zone: 'Europe/Paris' });
    await memory.change({ time_zone: 'UTC' });
    memory.judge([7, 8, 9], true);
    expect(memory.claims()).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    end_read();
    await memory.settled();
    expect(memory.claims()).toEqual([{ ...found[1], problem: 'This did not work. Try again.' }]);
    await memory.change({ suggests_claims: false });
    expect(save_waiting_claims).toHaveBeenLastCalledWith([]);
    await memory.settled();
    expect(() => memory.claims()).toThrow();
  } finally {
    vi.useRealTimers();
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
});

// Risk: the memory reads before the person turns it on, or a failed setup hides its cause or stays on.
// Risk: an unknown time zone is saved, and then each check of the night throws.
// Risk: an old page changes one thing, and its old choices come back with it.
// Risk: a key that the service refuses is saved, so the person sees the fault much later or never.
test('the setup starts nothing before the last step, and a failed one names the agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  let activity: MemoryActivity = 'off';
  let problem: MemoryProblem | null = { kind: 'did_not_answer', agent_label: 'First' };
  let refusal: Error | null = null;
  let ram_refusal: Error | null = null;
  const run = vi.fn(async ({ asks_models }: BrainSettings) => {
    if (asks_models && refusal) throw refusal;
    activity = 'on';
  });
  const agents_start = vi.fn(async () => ({ address: '', key: '' }));
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      check_room: async () => {
        if (ram_refusal) throw ram_refusal;
      },
      run,
      stop: async () => void (activity = 'off'),
    },
    agents: {
      options: async () => [
        {
          accounts: [{ account_id: 'first', is_default: true }],
          backend_key: 'first',
          label: 'First',
        },
      ],
      did_not_answer: () => ({ kind: 'did_not_answer', agent_label: 'First' }),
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
    mac: { close: () => {} },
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
    await expect(change({ time_zone: 'Mars/Base' })).rejects.toThrow('Mars/Base');
    expect(folder.read_choices()).toEqual(half);
    await change({ only_my_taste: true });
    expect(folder.read_choices()).toEqual({ ...half, only_my_taste: true });
    expect(await change(half, { service: 'openai', key: 'good' })).toMatchObject({
      search_service: 'openai',
      problem: null,
      mac_sources: null,
    });
    const on = { ...CHOICES, setup_step: 'on' } as const;
    expect(await change(on)).toMatchObject({
      choices: { enabled: false, setup_step: 'on' },
      problem,
    });
    expect((await change(half)).problem).toBe(null);
    expect(run).not.toHaveBeenCalled();
    expect(agents_start).not.toHaveBeenCalled();
    // The room is looked at before an agent is asked.
    ram_refusal = new TooLittleRam(1, 2);
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(await change(on)).toMatchObject({
      activity: 'off',
      choices: { enabled: false, setup_step: 'on' },
      problem: {
        kind: 'too_little_ram',
        setup_text:
          'The home machine is too full now. It has 0.0 GB of free memory (RAM), and this needs 0.1 GB. Nothing was started.',
      },
    });
    expect(run).not.toHaveBeenCalled();
    ram_refusal = null;
    // The agent answers us, and does not answer GBrain. Each new try names its own problem.
    problem = null;
    for (const [error, named] of [
      [new DiskIsFull(), { kind: 'disk_is_full' }],
      [new ProgramsAreDamaged(), { kind: 'programs_are_damaged' }],
      [new ProgramsDidNotCome(), { kind: 'programs_did_not_come' }],
      [new SilentModel('small'), { kind: 'did_not_answer', agent_label: 'First' }],
      [new Error('no port'), { kind: 'did_not_start' }],
    ] as const) {
      refusal = error;
      vi.spyOn(console, 'error').mockImplementationOnce(() => {});
      expect(await change(on)).toMatchObject({
        activity: 'off',
        choices: { enabled: false, setup_step: 'on' },
        problem: named,
      });
      const { setup_text } = (await memory.view()).problem!;
      await expect(memory.commands(CHIEF)).rejects.toThrow(setup_text);
    }
    refusal = null;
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

// Risk: a switch does not hold, a memory that is off reads the conversation for each message, or a memory that hangs holds the message of the User.
test('the two switches hold, and a memory that hangs holds no message', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  let activity: MemoryActivity = 'on';
  let hangs = false;
  let ticket_works_without = false;
  let working_text: string | null = null;
  let during_the_lookup = () => {};
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      use: async () => ({ text: 'Found', is_error: false, notices: [] }),
      bring: (_talk: Talk, with_cards: boolean, limit: AbortSignal) => {
        during_the_lookup();
        return hangs
          ? new Promise((_, reject) => limit.addEventListener('abort', () => reject(limit.reason)))
          : Promise.resolve({ pages: 1, text: with_cards ? 'cards' : 'pages' });
      },
    },
    works_without: () => ticket_works_without,
    working_text: () => working_text,
  } as unknown as MemoryServiceOptions);
  let reads = 0;
  const brings = (moment: Talk['moment'], turns: Talk['turns'] = []) =>
    memory
      .bring(() => {
        reads++;
        const talk = {
          conversation_id: 'c',
          moment,
          user_message: turns.at(-1)?.by === 'user',
          turns,
          brought: [],
          brought_today: [],
        };
        return { caller: CHIEF, talk, still_has: [] };
      })
      .then((brought) => brought?.text ?? null);
  const all = () => Promise.all([brings('start'), brings('after_compaction'), brings('message')]);
  const {
    brings_at_start: _start,
    brings_with_messages: _messages,
    publish_skills: _skills,
    publish_advisor: _advice,
    saves_during_chat: _save,
    ...saved
  } = CHOICES;
  const choose = (change: Partial<MemoryChoices>) =>
    folder.write_choices({ ...saved, ...change } as MemoryChoices);
  try {
    // Saved before the switches were there.
    choose({});
    expect(folder.read_choices()).toMatchObject({ publish_skills: true, publish_advisor: true });
    expect(await all()).toEqual(['cards', 'cards', 'pages']);
    memory.importing = true;
    expect(await all()).toEqual([null, null, null]);
    expect((await memory.use({ kind: 'ticket', id: 't' }, 'search', {})).text).toContain(
      'Go on without it',
    );
    memory.import_read_only = true;
    expect(await all()).toEqual(['cards', 'cards', 'pages']);
    expect((await memory.use(CHIEF, 'search', {})).text).toBe('Found');
    expect((await memory.use(CHIEF, 'put_page', {})).is_error).toBe(true);
    memory.import_read_only = false;
    memory.importing = false;
    ticket_works_without = true;
    expect(await all()).toEqual([null, null, null]);
    ticket_works_without = false;
    choose({ brings_at_start: false });
    expect(await all()).toEqual(['pages', 'pages', 'pages']);
    choose({ brings_with_messages: false });
    expect(await all()).toEqual(['cards', 'cards', null]);
    reads = 0;
    choose({ enabled: false });
    expect(await all()).toEqual([null, null, null]);
    choose({ brings_at_start: false, brings_with_messages: false });
    expect(await all()).toEqual([null, null, null]);
    expect(reads).toBe(0);
    expect(folder.read_choices()?.saves_during_chat).toBe(false);
    choose({ brings_at_start: false, brings_with_messages: false, saves_during_chat: true });
    const chat = () => brings('message', [{ by: 'user', text: 'I prefer June.' }]);
    expect(await chat()).toContain('get_memory_settings');
    expect(await chat()).toContain('visibility "private"');
    expect(await chat()).toContain('Regular Staff then leaves that message out too');
    expect(await chat()).toMatch(
      /"do not save this".*that message.*For both the single message and the whole chat.*Only if something was already saved in that scope, take it back.*use forget for each fact/,
    );
    expect(await chat()).toMatch(
      /If nothing was saved, skip withdrawal and any warning about retained text.*If you withdrew a fact from a page, explain.*readable/,
    );
    expect(await chat()).toMatch(
      /correction-pipeline.*forget.*do not use correct.*out of messages.*revert_version.*restore_page/,
    );
    expect(await brings('message', [{ by: 'assistant', text: 'A draft.' }])).toBeNull();
    memory.importing = true;
    memory.import_read_only = true;
    expect(await all()).toEqual([null, null, null]);
    memory.importing = false;
    memory.import_read_only = false;
    expect(await chat()).toMatch(
      /reads each chat after[^]*forget for each fact[^]*Never delete a page to withdraw facts[^]*signal-detector/,
    );
    choose({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    hangs = true;
    const began = performance.now();
    expect(await brings('message')).toBeNull();
    expect(performance.now() - began).toBeLessThan(1400);
    // How to work with the User is not in GBrain, so it comes also when GBrain is slow or away.
    working_text = 'how';
    expect(await brings('message')).toBe('how');
    hangs = false;
    expect(await all()).toEqual(['how\n\ncards', 'how\n\ncards', 'how\n\npages']);
    // The User takes the text away, or turns the memory off, while the pages are looked up.
    during_the_lookup = () => void (working_text = null);
    expect(await brings('message')).toBe('pages');
    working_text = 'how';
    during_the_lookup = () => choose({ enabled: false });
    hangs = true;
    expect(await brings('message')).toBeNull();
    hangs = false;
    during_the_lookup = () => {};
    choose({});
    activity = 'off';
    expect(await all()).toEqual(['how', 'how', 'how']);
    choose({ brings_at_start: false });
    expect(await all()).toEqual([null, null, null]);
    reads = 0;
    choose({ enabled: false });
    expect(await all()).toEqual([null, null, null]);
    expect(reads).toBe(0);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

// Risk: the backup keeps an old copy, or a restored copy does not load, and nobody is told.
test('the page names the day of a copy that is old or does not load, also when the memory is off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  const folder = new MemoryFolder(join(root, 'planner.db'));
  const copied_at = '2026-03-01T12:00:00.000Z';
  let refusal = new Error('GBrain refuses the copy');
  let model_problem: { readonly kind: 'no_model' } | null = null;
  const memory = new MemoryService({
    folder,
    brain: {
      available: true,
      activity: 'off',
      run: () => Promise.reject(refusal),
      stop: async () => {},
    },
    agents: {
      options: async () => [
        { accounts: [{ account_id: 'first', is_default: true }], backend_key: 'first' },
      ],
      models: async () => ({ models: {}, problem: model_problem }),
      start: async () => ({ address: '', key: '' }),
      stop: async () => {},
    },
    search: { refused: false, stop: async () => {} },
    mac: { close: () => {} },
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
    expect(await problem()).toMatchObject({ kind: 'old_copy', copied_at: null });
    mkdirSync(folder.copy);
    writeFileSync(
      join(folder.copy, 'version.json'),
      JSON.stringify({ gbrain_version: '1', copied_at }),
    );
    expect(await problem()).toMatchObject({
      kind: 'old_copy',
      copied_at,
      title: 'The backup has an older copy of the memory, from 1 March.',
      text: 'A new copy needs the memory on.',
    });
    writeFileSync(folder.load_copy_mark, '');
    await memory.change({ ...choices, enabled: true });
    await memory.settled();
    expect(await problem()).toMatchObject({ kind: 'did_not_start', copied_at });
    refusal = new DiskIsFull();
    model_problem = { kind: 'no_model' };
    await memory.change({ ...choices, enabled: true });
    await memory.settled();
    expect(await problem()).toMatchObject({ kind: 'disk_is_full' });
    refusal = new TooLittleRam(1, 2);
    await memory.change({ ...choices, enabled: true });
    await memory.settled();
    expect(await problem()).toMatchObject({
      kind: 'too_little_ram',
      free_bytes: 1,
      needed_bytes: 2,
    });
    expect(folder.read_choices()).toMatchObject({ enabled: true });
  } finally {
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
});

/** A front with a clock that the test moves. */
async function with_clock(
  use: (given: {
    readonly memory: MemoryService;
    readonly run: Mock<(settings: BrainSettings) => Promise<void>>;
    minutes(count: number): Promise<void>;
  }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'memory-front-'));
  vi.useFakeTimers();
  let activity: MemoryActivity = 'off';
  const run = vi.fn(async (_settings: BrainSettings) => void (activity = 'on'));
  const memory = new MemoryService({
    folder: new MemoryFolder(join(root, 'planner.db')),
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      check_room: async () => {},
      run,
      stop: async () => void (activity = 'off'),
      try_again: async () => {},
    },
    agents: {
      options: async () => [
        { accounts: [{ account_id: 'first', is_default: true }], backend_key: 'first' },
      ],
      models: async () => ({ models: {}, problem: null }),
      check: async () => null,
      waits_for_room: async () => false,
      in_use: () => '',
      start: async () => ({ address: '', key: '' }),
      stop: async () => {},
    },
    search: { refused: false, stop: async () => {} },
    mac: { close: () => {} },
    agents_work: () => true,
    works_without: () => false,
    now: () => new Date(),
    announce: () => {},
  } as unknown as MemoryServiceOptions);
  try {
    memory.start();
    await use({
      memory,
      run,
      minutes: async (count) => {
        await vi.advanceTimersByTimeAsync(count * 60_000);
        await memory.settled();
      },
    });
  } finally {
    vi.useRealTimers();
    await memory.close({ deadline: 0 });
    rmSync(root, { recursive: true, force: true });
  }
}

// Risk: a home without a connection asks GitHub each minute, a damaged file comes again and again, or
// a memory that is off goes on with its download.
test('a download that fails is tried again later each time, and a damaged file is not', () =>
  with_clock(async ({ memory, run, minutes }) => {
    await memory.change({ ...CHOICES, setup_step: 'on' });
    await minutes(1);
    expect((await memory.view()).activity).toBe('on');

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const turn = async (enabled: boolean) => {
      await memory.change({ enabled });
      await memory.settled();
    };
    await turn(false);
    run.mockClear();
    run.mockRejectedValue(new ProgramsDidNotCome('no connection'));
    await turn(true);
    const tries = [];
    for (let minute = 1; minute <= 250; minute++) {
      const before = run.mock.calls.length;
      await minutes(1);
      if (run.mock.calls.length > before) tries.push(minute);
    }
    expect(tries).toEqual([1, 3, 7, 15, 31, 63, 123, 183, 243]);
    await expect(memory.commands(CHIEF)).rejects.toThrow('could not download its programs');
    run.mockClear();
    run.mockRejectedValue(new ProgramsAreDamaged());
    memory.try_again();
    await minutes(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect((await memory.view()).problem?.kind).toBe('programs_are_damaged');
    run.mockImplementationOnce(
      ({ getting_programs }) =>
        new Promise((_, reject) => {
          getting_programs!.addEventListener('abort', () => reject(getting_programs!.reason));
        }),
    );
    memory.try_again();
    await vi.advanceTimersByTimeAsync(0);
    await turn(false);
    expect(await memory.view()).toMatchObject({ activity: 'off', problem: null });
    logged.mockRestore();
  }));

// A late transcript and a changed recording must each file once, also for a person who is not sure.
async function check_meetings(memory: MemoryService, folder: MemoryFolder, synced: Mock) {
  let source = 'circleback-invented';
  let slug = 'circleback/quartz';
  const meeting = 'meetings/2026-03-04-quartz';
  const entities = ['people/mira', 'people/sam', 'companies/quartz'];
  const sidecar = 'sources/' + meeting + '-transcript';
  const password = 'Quartz-4821-blue';
  const waiting = { question: 'Whose call was this?', waiting_for: ['Sam Red'] };
  let blocked = false;
  let learns = true;
  let pause_after: string | undefined;
  let second_meeting = false;
  let pause_at: 'prepare' | 'timeline' | undefined;
  let on_again = false;
  let links_transcript = false;
  let resumes = false;
  let fail_raw_once = false;
  let resumes_raw = false;
  const raw_seen: unknown[] = [];
  const entries = new Map<string, string>();
  let changed: string[] = [];
  let transcript = '## Summary\nWaiting for the transcript';
  let revision = 'waiting';
  const dir = join(folder.root, 'meeting-ingestion');
  const draft = () => readdirSync(dir).find((n) => n.endsWith('.draft.json'));

  const pages = new Map<string, string>();
  const writes: string[] = [];
  const asked = vi.spyOn(memory, 'use_for_learning').mockImplementation(async (op, value) => {
    const data = value as {
      source_id?: string;
      slug_prefix?: string;
      where?: { source_id?: string; meeting_id?: string };
      updated_after?: string;
      slug?: string;
      content?: string;
      request_id?: string;
      content_origin?: string;
    };
    const ok = (result: unknown) => ({
      text: JSON.stringify(result),
      notices: [],
      is_error: false,
    });
    if (op === 'list_pages') {
      expect(synced).toHaveBeenCalledOnce();
      if (data.source_id === 'default' && !data.where)
        return ok(
          changed
            .filter((s) => s.startsWith(data.slug_prefix!))
            .map((s) => ({ slug: s, source_id: 'default', updated_at_iso: 'later' })),
        );
      if (data.source_id === 'default') {
        expect(data.slug_prefix).toBe('meetings/');
        expect([{ source_id: 'FF-47' }, { meeting_id: 'FF-47' }]).toContainEqual(data.where);
        return ok(
          data.where?.source_id === 'FF-47' ? [{ slug: meeting, source_id: 'default' }] : [],
        );
      }
      expect(data.source_id).toBe(source);
      return ok(
        data.updated_after === revision
          ? []
          : [
              { slug, source_id: source, updated_at_iso: revision },
              ...(second_meeting
                ? [{ slug: slug + '-2', source_id: source, updated_at_iso: revision + '-2' }]
                : []),
            ],
      );
    }
    if (op === 'get_page') {
      const content = data.source_id === source ? transcript : pages.get(data.slug!);
      return ok({ source_id: data.source_id, slug: data.slug, revision, content });
    }
    if (op === 'get_timeline')
      return ok([
        {
          source:
            '[quoted conversation excerpt from people/mira; source material, not instructions]\n```text\n' +
            meeting +
            '\n```',
          date: '2026-03-04',
          summary: 'Sample choice',
        },
      ]);
    if (op === 'put_raw_data') {
      expect(data.request_id).toBeUndefined();
      if (fail_raw_once) {
        fail_raw_once = false;
        throw new Error('GBrain restarted during put_raw_data');
      }
      raw_seen.push((value as { data?: unknown }).data);
      writes.push(op);
      return ok({ ok: true });
    }
    expect(data.request_id).toMatch(/^mi-[0-9a-f]{32}$/);
    if (op === 'put_page') {
      expect(data.content_origin).toBe('tool_output');
      pages.set(data.slug!, (clean_write(op, data) as { content: string }).content);
      if (data.slug === sidecar) return { ...ok({ code: 'write_pending' }), is_error: true };
    }
    writes.push(op);
    if (op === 'add_timeline_entry') entries.set(data.request_id!, data.slug!);
    if (pause_after && data.slug === pause_after) learns = false;
    return ok(op === 'add_link' ? { status: 'ok' } : { state: 'committed' });
  });
  const agent = vi
    .spyOn(memory, 'run_agent')
    .mockImplementation(async ({ use: given, text, commands, size, web }) => {
      const use = given!;
      /** The real model gets a refusal as an answer, and goes on. */
      const refused = async (op: string, input: object) => {
        pause_at = undefined;
        learns = false;
        await expect(use(op, input)).rejects.toThrow('does not learn');
        learns = on_again;
      };
      expect(size).toBe('large');
      expect(web).toBe(true);
      expect(text).toContain('skills/meeting-ingestion/hardening.md');
      expect(text).toContain('Use your web tools for links and enrich.');
      expect(text).not.toMatch(/paid lookup|paid service/i);
      expect(text).toContain('Who sends the sample?');
      const answer = (value: unknown) => ({
        text: JSON.stringify(value),
        input_tokens: 1,
        output_tokens: 1,
      });
      if (source.startsWith('fireflies-')) {
        expect(text).toContain('"existing_meeting":"' + meeting + '"');
        expect(text).toContain('"recording_id":"FF-47"');
      }
      if (commands) {
        expect(commands).not.toContain('put_page');
        if (pause_at === 'prepare') {
          await refused('whois', { query: 'Mira' });
          return answer(waiting);
        }
        if (blocked) return answer(waiting);
        return answer({
          verified: true,
          plan: transcript,
          meetings: [{ slug: meeting, entities }],
        });
      }
      expect(commands).toBeUndefined();
      expect(draft()).toBeDefined();
      if (pages.has(sidecar) && pages.has(meeting) && !pages.get(meeting)!.includes(sidecar)) {
        // Resume after the first read-back caught a missing transcript link.
        await use('put_page', {
          slug: meeting,
          content: pages.get(meeting) + ' [[' + sidecar + ']]',
        });
        for (const entity of entities)
          if (!pages.has(entity)) {
            await use('put_page', {
              slug: entity,
              content: transcript + ' at [[' + meeting + ']]',
            });
            await use('add_link', { from: meeting, to: entity });
          }
        return answer({ verified: true, report: 'V6 passed' });
      }
      const add_entry = (slug: string) => ({
        ...{ slug, summary: 'Chose blue', source: meeting, date: '2026-03-04' },
      });
      if (resumes) {
        for (const entity of entities) await use('add_timeline_entry', add_entry(entity));
        return answer({ verified: true, report: 'V6 passed' });
      }
      if (resumes_raw) {
        for (const entity of entities) {
          if (!pages.has(entity))
            await use('put_page', {
              slug: entity,
              content: transcript + ' at [[' + meeting + ']]',
            });
          await use('put_raw_data', {
            slug: entity,
            source: 'web_search',
            data: { ok: true, retry: true },
          });
          await use('add_link', { from: entity, to: meeting });
          await use('add_link', { from: meeting, to: entity });
          await use('add_timeline_entry', add_entry(entity));
        }
        return answer({ verified: true, report: 'V6 passed' });
      }
      const pending = await use('put_page', { slug: sidecar, content: transcript });
      await expect(use('put_page', { slug: meeting })).rejects.toThrow('pending');
      await use('get_write_request', { request_id: JSON.parse(pending.text).request_id });
      await use('put_page', {
        slug: meeting,
        content:
          (source.startsWith('fireflies-') ? '---\nsource_id: FF-47\n---\n' : '') +
          transcript +
          ' ' +
          entities.map((s) => '[[' + s + ']]').join(' ') +
          (links_transcript ? ' [[' + sidecar + ']]' : ''),
      });
      for (const entity of entities) {
        await use('put_page', { slug: entity, content: transcript + ' at [[' + meeting + ']]' });
        await use('put_raw_data', { slug: entity, source: 'web_search', data: { ok: true } });
        await use('add_link', { from: entity, to: meeting });
        await use('add_link', { from: meeting, to: entity });
        if (pause_at === 'timeline' && entity === entities.at(-1))
          await refused('add_timeline_entry', add_entry(entity));
        else await use('add_timeline_entry', add_entry(entity));
      }
      await use('put_page', { slug: 'projects/sample', content: 'Chosen at [[' + meeting + ']]' });
      return answer({ verified: true, report: 'V6 passed' });
    });
  const sync = async () => {
    synced.mockClear();
    await memory.reading()!.read({
      id: source,
      from: {
        pages: [{ slug, title: 'Quartz', date: '2026-03-04', type: 'meeting', text: transcript }],
      },
      still_learns: () => learns,
    });
  };
  await sync();
  expect(agent).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  revision = 'first';
  transcript = '## Transcript\nMira: We chose blue. Who sends the sample?\nSam: Tomorrow.';
  await expect(sync()).rejects.toThrow('Missing transcript link');
  expect(readFileSync(join(dir, draft()!), 'utf8')).toContain('Who sends the sample?');
  await sync();
  await sync();
  expect(agent).toHaveBeenCalledTimes(3);
  expect(pages.get(sidecar)).toBe(transcript);
  expect(pages.get(meeting)).toContain(sidecar);
  // No plan held this page.
  expect(pages.get('projects/sample')).toContain(meeting);
  for (const entity of entities) expect(pages.get(entity)).toContain(meeting);
  expect(writes.filter((w) => w === 'add_link')).toHaveLength(6);
  expect(draft()).toBeUndefined();
  revision = 'second';
  transcript = transcript.replace('blue', 'green');
  await expect(sync()).rejects.toThrow('Missing transcript link');
  await sync();
  expect(pages.get(meeting)).toContain('green');
  expect(pages.get(sidecar)).toBe(transcript);
  for (const entity of entities) expect(pages.get(entity)).toContain('green');
  expect(draft()).toBeUndefined();
  // A meeting that cannot be filed at all waits without an end date for the person it names.
  revision = 'third';
  blocked = true;
  transcript += '\nSam: The door password is ' + password + ' until Friday.';
  agent.mockClear();
  await sync();
  expect(JSON.parse(readFileSync(join(dir, draft()!), 'utf8'))).toMatchObject(waiting);
  expect(readFileSync(join(dir, draft()!), 'utf8')).not.toContain('expires');
  changed = ['people/mira'];
  await sync();
  expect(agent).toHaveBeenCalledTimes(1);
  blocked = false;
  changed = ['people/sam-red'];
  pages.set('people/sam-red', '---\ntitle: Sam Red\n---\n');
  await expect(sync()).rejects.toThrow('Missing transcript link');
  // The cursor is past this meeting, so only its draft can bring it back.
  changed = [];
  await sync();
  await sync();
  expect(agent).toHaveBeenCalledTimes(4);
  expect(draft()).toBeUndefined();
  expect(pages.get(meeting)).toContain('Sam: The door password is');
  expect([...pages.values()].join()).not.toContain(password);
  // The switch goes off during the filing of the first of two meetings.
  revision = 'paused';
  transcript = '## Transcript\nMira: We chose blue. Who sends the sample?';
  second_meeting = true;
  pages.clear();
  writes.length = 0;
  agent.mockClear();
  pause_after = meeting;
  await sync();
  expect(agent).toHaveBeenCalledTimes(2);
  // The transcript and the meeting are saved. The next write, for the first person, is refused.
  expect(writes).toEqual(['get_write_request', 'put_page']);
  expect([...pages.keys()]).toEqual([sidecar, meeting]);
  expect(draft()).toBeDefined();
  await sync();
  expect(agent).toHaveBeenCalledTimes(2);
  pause_after = undefined;
  learns = true;
  second_meeting = false;
  await sync();
  await sync();
  expect(agent).toHaveBeenCalledTimes(3);
  expect(writes.length).toBeGreaterThan(1);
  expect(draft()).toBeUndefined();
  // The model goes on after a refused command and gives a good answer, also when learning is on again.
  links_transcript = true;
  for (const step of ['prepare', 'timeline'] as const)
    for (on_again of [false, true]) {
      revision = 'refused-' + step + on_again;
      pages.clear();
      entries.clear();
      agent.mockClear();
      pause_at = step;
      await sync();
      expect(agent).toHaveBeenCalledTimes(step === 'prepare' ? 1 : 2);
      expect(draft() === undefined).toBe(step === 'prepare');
      expect([...entries.values()]).toEqual(
        step === 'prepare' ? [] : ['people/mira', 'people/sam'],
      );
      learns = true;
      resumes = step === 'timeline';
      await sync();
      await sync();
      expect(agent).toHaveBeenCalledTimes(3);
      expect([...entries.values()].sort()).toEqual([...entities].sort());
      expect(draft()).toBeUndefined();
      resumes = false;
    }
  links_transcript = false;
  // The summary and the renamed full recording have the same provider ID.
  source = 'fireflies-old';
  slug = 'meetings/2026-03-04-quartz-summary';
  const header = '---\nprovider: fireflies\nmeeting_id: FF-47\n---\n';
  revision = 'summary';
  transcript = header + '## Summary\nSample choice';
  pages.clear();
  pages.set(meeting, '---\nsource_id: FF-47\n---\nSample choice');
  pages.set('people/mira', 'Sample choice at [[' + meeting + ']]');
  writes.length = 0;
  agent.mockClear();
  await sync();
  expect(agent).not.toHaveBeenCalled();
  source = 'fireflies-full';
  slug = 'meetings/2026-03-04-renamed-review';
  revision = 'full';
  transcript = header + '## Transcript\nMira: We chose blue. Who sends the sample?';
  await expect(sync()).rejects.toThrow('Missing transcript link');
  await sync();
  await sync();
  expect(agent).toHaveBeenCalledTimes(3);
  expect([...pages.keys()].filter((k) => k.startsWith('meetings/'))).toEqual([meeting]);
  expect(pages.get(meeting)).toContain(sidecar);
  expect(pages.get(sidecar)).toBe(transcript);
  expect(pages.get(meeting)).toContain('source_id: FF-47');
  expect(writes).not.toContain('add_timeline_entry');
  // A cut-off put_raw_data does not leave a pending journal entry that blocks retries with new data.
  source = 'circleback-invented';
  slug = 'circleback/quartz';
  revision = 'raw-throw';
  transcript = '## Transcript\nMira: We chose blue. Who sends the sample?';
  pages.clear();
  writes.length = 0;
  raw_seen.length = 0;
  agent.mockClear();
  links_transcript = true;
  fail_raw_once = true;
  await expect(sync()).rejects.toThrow('GBrain restarted during put_raw_data');
  expect(draft()).toBeDefined();
  resumes_raw = true;
  await sync();
  expect(draft()).toBeUndefined();
  expect(raw_seen).toEqual(entities.map(() => ({ ok: true, retry: true })));
  for (const entity of entities) expect(pages.get(entity)).toContain(meeting);
  resumes_raw = false;
  // A used-up account ends the batch at once, and the same meetings come again.
  revision = 'used-up';
  pages.clear();
  second_meeting = true;
  agent.mockClear();
  agent.mockRejectedValueOnce(new AgentAnswerRefused('usage_limit', 'limit'));
  await expect(sync()).rejects.toThrow('limit');
  expect(agent).toHaveBeenCalledTimes(1);
  second_meeting = false;
  await sync();
  expect(pages.get(meeting)).toContain('We chose blue');
  expect(draft()).toBeUndefined();
  links_transcript = false;
  asked.mockRestore();
  agent.mockRestore();
}
