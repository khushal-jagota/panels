import { readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { IpcResponse } from '../../executor/wire.generated.ts';
import type { Maker, Reminded, Sent, Start } from './contracts.ts';
import { open_record } from './record/index.ts';
import { create_requests } from './requests/run.ts';
import { create_worker } from './worker.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const ask = (number: number, ...commands: string[]) =>
  '```staff\n' +
  JSON.stringify({
    reply_to: number,
    calls: commands.map((command) => ({ command, text: 'Words.' })),
  }) +
  '\n```';

const NOTHING_CHANGED = /^\[Regular Staff \d+\]\nThis turn changed nothing/;
const unconfirmed = (publication: 'unknown' | 'queued'): Partial<IpcResponse> => ({
  unconfirmed: { request_id: '', submission_id: '', publication },
});
/** A maker that a test can cut, and a home that counts its writes. */
function world(answers: Record<number, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-worker-')));
  roots.push(root);
  const state = {
    now: 0,
    stage: 'needs_count',
    starts: [] as string[],
    sent: [] as [number, string][],
    writes: [] as string[],
    chat: [] as string[],
    reminded: { state: 'reminded', words: 'No answer yet.' } as Reminded,
    start: (): Start => ({ state: 'started', task: 'task' }),
    send: (): Sent => ({ state: 'sent' }),
    /** Runs before each read. */
    on_read: (_number: number) => {},
    /** The maker refuses the turn, for example at an empty limit. */
    failed: '',
    /** Answers that went by while no program listened. */
    lost: new Set<number>(),
    on_write: () => {},
    on_ticket: () => {},
    /** While a write waits for the home. */
    on_wait: () => {},
    /** What the machine code knows of a write that began. */
    kept: unconfirmed('unknown'),
  };
  const maker: Maker = {
    label: 'The cloud',
    async start(name) {
      state.starts.push(name);
      return state.start();
    },
    async send(_task, number, text) {
      state.sent.push([number, text]);
      return state.send();
    },
    async read(_task, number) {
      state.on_read(number);
      if (state.failed) return { state: 'failed', words: state.failed };
      if (state.lost.delete(number)) return { state: 'lost' };
      const reminded = reminders().some(([reminder]) => reminder === number);
      const answer = answers[number] ?? (reminded ? 'No work left.' : undefined);
      return answer === undefined ? { state: 'working' } : { state: 'ended', answer };
    },
    look_again_ms: () => 30_000,
    remind: async () => state.reminded,
    async stop() {},
  };
  const reminders = () => state.sent.filter(([, text]) => NOTHING_CHANGED.test(text));
  /** Each call is a new program with the saved record. */
  const open = () => {
    const record = open_record(root);
    const seen = new Set<string>();
    return create_worker({
      ...{
        maker,
        record,
        async ticket() {
          state.on_ticket();
          return { stage: state.stage, starting_branch: null, project: null };
        },
      },
      requests: create_requests({
        ...{ record, artifacts: root, folder: root, checkout: root },
        ask_machine: async () => ({ request_id: '', result: null, error: null, ...state.kept }),
        async wait(_ms, signal) {
          state.on_wait();
          signal.throwIfAborted();
        },
        async run(_program, args, { environment } = {}) {
          const id = environment!.REGULAR_STAFF_WRITE_ID!;
          if (!seen.has(id)) state.writes.push(args[0]!);
          seen.add(id);
          state.on_write();
          return { code: 0, stdout: `did ${args[0]}`, stderr: '' };
        },
      }),
      new_name: () => `name-${state.starts.length + 1}`,
      now_ms: () => state.now,
      async wait(ms, signal) {
        signal.throwIfAborted();
        state.now += ms;
        if (state.now > 24 * 3_600_000) throw new Error('No answer came for a day.');
      },
    });
  };
  const signal = new AbortController().signal;
  const chat = { text: (words: string) => void state.chat.push(words), step: () => () => {} };
  return {
    state,
    root,
    maker,
    open,
    turn: (words: string) => open().turn(words, chat, signal),
    chat,
    reminders,
  };
}

test('a turn runs the requests, sends their results and ends with an answer', async () => {
  const { state, turn } = world({ 1: ask(1, 'recap'), 2: 'The count is 4.' });
  await turn('Count.');
  expect(state.sent.map(([number]) => number)).toEqual([1, 2]);
  expect(state.sent[0]![1]).toMatch(
    /^\[Regular Staff 1\]\n[^]*\nCount\.\n\nIf you need a command [^\n]*$/,
  );
  expect(state.sent[1]![1]).toBe('[Regular Staff 2]\n[1.1] recap\ndid recap');
  expect(state.chat).toEqual(['The count is 4.']);

  // Only a request that changed something keeps the turn from the one reminder.
  const silent = world({
    1: ask(1, 'ticket show', 'no command'),
    2: 'It is 4.',
    3: 'No work left.',
  });
  await silent.turn('How many?');
  expect(silent.state.sent.map(([, text]) => NOTHING_CHANGED.test(text))).toEqual([
    false,
    false,
    true,
  ]);
  expect(silent.state.chat).toEqual(['It is 4.', 'No work left.']);
  const file = world({ 1: ask(1, 'file put count.md'), 2: 'Saved.' });
  await file.turn('Count.');
  expect(file.state.sent).toHaveLength(2);
});

// Risk: the machine code stops in a turn, and a request runs twice or its result is lost.
test('a new program goes on where the last one stopped', async () => {
  const answers: Record<number, string> = {
    1: ask(1, 'recap', 'send-message --owner'),
    2: 'The count is 4.',
  };
  const { state, turn } = world(answers);
  state.on_write = () => {
    if (state.writes.length === 2) throw new Error('stopped');
  };
  await expect(turn('Count.')).rejects.toThrow('stopped');
  state.on_write = () => {};
  state.writes = [];
  // A second, different answer runs nothing.
  state.lost.add(1);
  answers[1] = ask(1, 'send-message --owner', 'recap');
  await turn('Your last turn was cut off.');
  expect(state.starts).toHaveLength(1);
  expect(state.writes).toEqual(['send-message']);
  expect(state.sent.at(-1)![1]).toBe(
    '[Regular Staff 2]\n[1.1] recap\ndid recap\n\n[1.2] send-message --owner\ndid send-message\n\nYour last turn was cut off.',
  );

  const silent = world({ 1: 'It is 4.', 2: 'Nothing.', 3: 'Nothing.' });
  silent.state.on_read = (number) => {
    if (number === 2) throw new Error('stopped');
  };
  await expect(silent.turn('How many?')).rejects.toThrow('stopped');
  silent.state.on_read = () => {};
  await silent.turn('Your last turn was cut off.');
  expect(silent.state.sent.map(([number]) => number)).toEqual([1, 2, 3]);
  expect(silent.reminders()).toHaveLength(1);
});

// Risk: an old request changes what a person decided since, or the Worker asks again for what ran.
test('after a stop or at another Stage, nothing more runs and the Worker hears what ran', async () => {
  const next = world({
    1: ask(1, 'ticket propose', 'recap', 'file put report.md', 'send-message --owner'),
    2: 'Good.',
  });
  const report = join(next.root, 'report.md');
  writeFileSync(report, 'First.');
  next.state.on_write = () => {
    next.state.stage = 'needs_other';
  };
  await next.turn('Count.');
  expect(readFileSync(report, 'utf8')).toBe('First.');
  expect(next.state.writes).toEqual(['ticket', 'recap']);
  for (const command of ['file put report.md', 'send-message --owner'])
    expect(next.state.sent[1]![1]).toContain(command + '\nThis did not run. The Stage ended.');

  const resumed = world({ 1: ask(1, 'ticket propose', 'recap', 'recap'), 2: 'Good.' });
  resumed.state.on_write = () => {
    resumed.state.stage = 'done';
    throw new Error('cut');
  };
  await expect(resumed.turn('Count.')).rejects.toThrow('cut');
  resumed.state.kept = { receipt: 'accepted', result: { state: 'filed' } };
  resumed.state.on_write = () => {};
  await resumed.turn('Go on.');
  expect(resumed.state.writes).toEqual(['ticket', 'recap']);
  expect(resumed.state.sent[1]![1]).toContain('[1.3] recap\nThis did not run.');

  for (const change of ['stop', 'stage'] as const) {
    const { state, open, turn, chat } = world({
      1: ask(1, 'recap', 'send-message --owner', 'ticket create'),
      2: 'Good.',
    });
    const worker = open();
    const abort = new AbortController();
    state.on_write = () => {
      if (state.writes.length < 2) return;
      if (change === 'stop') void worker.stop();
      abort.abort();
      throw new Error('cut');
    };
    await expect(worker.turn('Count.', chat, abort.signal)).rejects.toThrow('cut');
    if (change === 'stage') state.stage = 'needs_other';
    state.kept =
      change === 'stage'
        ? { receipt: 'accepted', result: { state: 'sent' } }
        : unconfirmed('queued');
    const second = change === 'stage' ? /This is done[^]*sent/ : /It is not known/;
    await turn('Go on.');
    expect(state.writes).toEqual(['recap', 'send-message']);
    const told = state.sent[1]![1].split(/\n\n(?=\[1\.)/);
    expect(told[0]).toMatch(/\[1\.1] recap\nThis is done\. Its result:\ndid recap$/);
    expect(told[1]).toMatch(second);
    expect(told[2]).toBe('[1.3] ticket create\nThis did not run.\n\nGo on.');
  }
  // The stop comes before the answer, in the last request, or while the next message is made.
  for (const when of ['on_read', 'on_write', 'on_ticket'] as const) {
    const { state, open, turn, chat } = world({ 1: ask(1, 'recap'), 2: 'Good.', 3: 'Good.' });
    const worker = open();
    const abort = new AbortController();
    state[when] = () => {
      if (when === 'on_ticket' && !state.writes.length) return;
      void worker.stop();
      abort.abort();
    };
    await expect(worker.turn('Count.', chat, abort.signal)).rejects.toThrow();
    state[when] = () => {};
    await turn('Go on.');
    // The stopped turn gets no reminder. The new one changed nothing either, so it gets its own.
    expect(state.sent.map(([, text]) => NOTHING_CHANGED.test(text))).toEqual([false, false, true]);
    expect(state.sent[1]![1]).toMatch(
      when === 'on_read'
        ? /stopped[^]*\[1\.1] recap\nThis did not run\.\n\nGo on\.$/
        : /did recap\n\nThe User stopped the turn here\.\n\nGo on\.$/,
    );
  }
  // The stop comes while the reminder is made. It is never sent, also not in the next turn.
  const silent = world({ 1: 'It is 4.', 2: 'Nothing.', 3: ask(3, 'recap'), 4: 'Good.' });
  const stopping = silent.open();
  const cut = new AbortController();
  silent.state.on_ticket = () => {
    if (!silent.state.sent.length) return;
    cut.abort();
    void stopping.stop();
  };
  await expect(stopping.turn('How many?', silent.chat, cut.signal)).rejects.toThrow();
  silent.state.on_ticket = () => {};
  await silent.turn('Go on.');
  expect(silent.reminders()).toEqual([]);
  expect(silent.state.sent[1]![1]).toBe('[Regular Staff 3]\nGo on.');
  // The new words still wait for a write of the turn before.
  const { state, open, turn, chat } = world({ 1: ask(1, 'recap'), 2: 'Good.' });
  state.on_write = () => {
    throw new Error('cut');
  };
  await expect(turn('Count.')).rejects.toThrow('cut');
  state.kept = unconfirmed('queued');
  const worker = open();
  const abort = new AbortController();
  state.on_wait = () => {
    void worker.stop();
    abort.abort();
  };
  await expect(worker.turn('Paint it red.', chat, abort.signal)).rejects.toThrow();
  await turn('Go on.');
  expect(state.sent[1]![1]).toMatch(
    /It is not known if this ran[^]*Paint it red\.\n\nThe User stopped the turn here\.\n\nGo on\.$/,
  );
});

// Risk: an unknown start makes a second task that works beside the first one.
test('an unknown start is tried one more time, and then fails in words', async () => {
  const lost = world({});
  lost.state.start = () => ({ state: 'unknown' });
  await expect(lost.turn('Count.')).rejects.toThrow('did not say if a task started, two times');
  expect(lost.state.starts).toEqual(['name-1', 'name-2']);
  expect(lost.state.sent).toEqual([]);
});

// Risk: a lost answer hangs the Ticket, or its message counts as new work.
test('a lost answer brings the same message again, with the same number', async () => {
  const { state, turn } = world({ 1: 'The count is 4.' });
  state.lost.add(1);
  await turn('Count.');
  expect(state.sent.map(([number]) => number)).toEqual([1, 1, 2]);
  expect(state.sent[1]![1]).toMatch(/^\[Regular Staff 1, sent again\]\n[^]*\nCount\.\n/);
  expect(state.chat).toEqual(['The count is 4.', 'No work left.']);

  const limit = world({ 1: 'The count is 4.', 2: 'It is red.' });
  limit.state.failed = 'No plan left.';
  await expect(limit.turn('Count.')).rejects.toThrow('No plan left.');
  limit.state.failed = '';
  limit.state.lost.add(1);
  await limit.turn('Paint it red.');
  expect(limit.state.sent.map(([number]) => number)).toEqual([1, 1, 2, 3]);
  expect(limit.state.sent[2]![1]).toBe('[Regular Staff 2]\nPaint it red.');
  expect(limit.state.chat).toEqual(['The count is 4.', 'It is red.', 'No work left.']);
  // A refused reminder ends its turn, and the next turn does not send it again.
  const refused = world({ 1: 'It is 4.', 3: ask(3, 'recap'), 4: 'Good.' });
  refused.state.on_read = (number) => {
    refused.state.failed = number === 2 ? 'No plan left.' : '';
  };
  await expect(refused.turn('How many?')).rejects.toThrow('No plan left.');
  await refused.turn('Go on.');
  expect(refused.state.sent.map(([number]) => number)).toEqual([1, 2, 3, 4]);
  expect(refused.state.sent[2]![1]).toBe('[Regular Staff 3]\nGo on.');
});

// Risk: two programs send to one task after a restart.
test('a program that is left of an earlier start sends nothing more', async () => {
  const { state, open, chat } = world({ 1: ask(1, 'recap'), 2: 'Good.' });
  const old = open();
  open();
  await expect(old.turn('Count.', chat, new AbortController().signal)).rejects.toThrow('newer');
  expect(state.starts).toEqual([]);
  expect(state.sent).toEqual([]);
});

test('three wrong forms in a row end the turn', async () => {
  const { state, turn } = world({ 1: ask(9, 'recap'), 2: ask(9, 'recap'), 3: ask(9, 'recap') });
  await expect(turn('Count.')).rejects.toThrow('wrong form three times');
  expect(state.writes).toEqual([]);
  // After a restart, the Worker still hears of it.
  const cut = world({ 1: ask(9, 'recap'), 2: 'Good.' });
  cut.state.on_ticket = () => {
    if (cut.state.sent.length) throw new Error('cut');
  };
  await expect(cut.turn('Count.')).rejects.toThrow('cut');
  cut.state.on_ticket = () => {};
  await cut.turn('Go on.');
  expect(cut.state.sent[1]![1]).toMatch(/wrong form, so nothing ran[^]*Go on\.$/);
});

// Risk: a start that never ran counts as an unknown start.
test('a maker that cannot start starts nothing, and a very late answer is asked for', async () => {
  const answers: Record<number, string> = {};
  const { state, maker, turn } = world(answers);
  let reason: string | null = 'GitHub is signed out.';
  maker.cannot_start = async () => reason;
  await expect(turn('Count.')).rejects.toThrow('GitHub is signed out.');
  await expect(turn('Again.')).rejects.toThrow('GitHub is signed out.');
  await expect(turn('Again.')).rejects.toThrow('GitHub is signed out.');
  expect(state.starts).toEqual([]);
  reason = null;
  state.on_read = () => {
    if (state.now > 60 * 60_000) for (const number of [1, 2, 3, 4]) answers[number] = 'Good.';
  };
  await turn('Go on.');
  expect(state.starts).toHaveLength(1);
  expect(state.chat).toContain('No answer yet.');
});

// Risk: the Ticket waits without end for a session that is dead.
test('a dead task ends the turn, and the next message does not wait for it', async () => {
  const { state, turn } = world({});
  state.on_read = () => {
    if (state.now > 31 * 60_000) state.reminded = { state: 'gone' };
  };
  await expect(turn('Count.')).rejects.toThrow('is gone. Restart the Worker.');
  const ended = state.now;
  state.send = () => ({ state: 'gone' });
  await expect(turn('Go on.')).rejects.toThrow('is gone.');
  expect(state.now).toBe(ended);

  // A Stop, and then a restart: the first look at the old answer already asks.
  const stopped = world({});
  const stop = new AbortController();
  stopped.state.on_read = () => stop.abort();
  const worker = stopped.open();
  await expect(worker.turn('Count.', stopped.chat, stop.signal)).rejects.toThrow();
  await worker.stop();
  stopped.state.on_read = () => {};
  stopped.state.reminded = { state: 'refused', words: 'The project is public.' };
  const before = stopped.state.now;
  await expect(stopped.turn('Go on.')).rejects.toThrow('The project is public.');
  expect(stopped.state.now).toBe(before);
});
