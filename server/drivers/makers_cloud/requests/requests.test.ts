import { execFileSync } from 'node:child_process';
import {
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { IpcResponse } from '../../../executor/wire.generated.ts';
import { open_record, type Facts } from '../record/index.ts';
import { read_requests } from './read.ts';
import { create_requests, results_text, type RunProgram } from './run.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const unconfirmed = (publication: 'unknown' | 'preparing' | 'queued'): Partial<IpcResponse> => ({
  unconfirmed: { request_id: '', submission_id: '', publication },
});
const NEVER_ARRIVED = unconfirmed('unknown');
function setup(
  answer: (args: readonly string[]) => { code: number | null; stdout: string; stderr?: string },
  /** What the machine code knows of a write. Null: it is away. */
  kept: () => Partial<IpcResponse> | null = () => NEVER_ARRIVED,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-requests-')));
  roots.push(root);
  const artifacts = join(root, 'artifacts');
  const folder = join(root, 'chat');
  mkdirSync(artifacts);
  mkdirSync(folder);
  const ran: { program: string; args: readonly string[]; input?: string; write_id?: string }[] = [];
  const run: RunProgram = async (program, args, { input, environment } = {}) => {
    ran.push({ program, args, input, write_id: environment?.REGULAR_STAFF_WRITE_ID });
    return { stderr: '', ...answer(args) };
  };
  const open = (execute: RunProgram = run) => {
    const record = open_record(folder);
    return create_requests({
      ...{ record, run: execute, artifacts, folder, checkout: root },
      transfer_prefix: 'trial/',
      async ask_machine(question, write_id) {
        const answer = { request_id: '', result: null, error: null };
        if (question === 'forget_answer') return answer;
        ran.push({ program: 'machine', args: [question], write_id });
        const known = kept();
        if (!known) throw new Error('The machine code is away.');
        return { ...answer, ...known };
      },
      wait: async (_ms, signal) => signal.throwIfAborted(),
    });
  };
  const text = 'message';
  open_record(folder).save({
    open: {
      number: 7,
      text,
      stage: 'needs_count',
      tried: true,
      sent: true,
      stopped: false,
      requests: {},
    },
  });
  const ask = (
    command: string,
    words: string | null = null,
    place = 1,
    signal = new AbortController().signal,
  ) => open().run_request({ command, text: words }, place, async () => 'needs_count', signal);
  const facts = () => JSON.parse(readFileSync(join(folder, 'record.json'), 'utf8')) as Facts;
  const saved = (place = 1) => facts().open!.requests[place];
  const changed = () => facts().turn?.changed ?? false;
  return { root, artifacts, folder, ran, ask, saved, changed, open };
}
const block = (value: unknown) => '```staff\n' + JSON.stringify(value) + '\n```';

// Risk: text of the cloud runs as something else than the Worker asked, or for another message.
test('only a correct last block for this message gives requests', () => {
  const calls = [{ command: 'recap', text: 'Done.\n```staff\n{}\n```' }];
  expect(read_requests(`Words.\n${block({ reply_to: 7, calls })}\n`, 7)).toEqual({
    state: 'requests',
    requests: [calls[0]],
    rest: 'Words.',
  });
  expect(read_requests('Only words.', 7).state).toBe('none');
  for (const wrong of [
    block({ reply_to: 6, calls }),
    `${block({ reply_to: 7, calls })}\nMore words.`,
    block({ reply_to: 7, calls: [{ command: 'recap', args: ['x'] }] }),
    '```panels\n{"reply_to": 7',
  ])
    expect(read_requests(wrong, 7).state).toBe('wrong');
});

// Risk: a stop between the write and its saved answer sends a message two times, or loses it.
test('after a stop, a write is asked for by its ID and does not run again', async () => {
  const request = { command: 'ticket show', text: null };
  const full = 'x'.repeat(200 * 1024);
  expect(
    results_text(1, [
      { request, result: full },
      { request: { command: 'recap', text: 'Count.' }, result: 'This did not run.' },
    ]),
  ).toContain('[1.2] recap\nThis did not run.');
  for (const arrived of [true, false]) {
    let cut = true;
    const { root, artifacts, ran, ask } = setup(
      () => {
        if (cut) throw new Error('The program stopped.');
        return { code: 0, stdout: 'sent' };
      },
      () => (arrived ? { receipt: 'accepted', result: { state: 'sent' } } : NEVER_ARRIVED),
    );
    await expect(ask('send-message --owner', 'Hello.')).rejects.toThrow('stopped');
    cut = false;
    // What is wrong only now does not change what ran.
    if (arrived) symlinkSync(root, join(artifacts, 'out'));
    const result = arrived ? '{"state":"sent"}' : 'sent';
    expect(await ask('send-message --owner', 'Hello.')).toBe(result);
    expect(await ask('send-message --owner', 'Hello.')).toBe(result);
    const id = ran[0]!.write_id;
    expect(id).toBeTruthy();
    expect(ran.map(({ args, write_id }) => [args[0], write_id])).toEqual([
      ['send-message', id],
      ['retry', id],
      ...(arrived
        ? []
        : [
            ['retry', id],
            ['send-message', id],
          ]),
    ]);
  }
});

// Risk: a write that still waits counts as done or as failed, and the Worker asks for it again.
test('a write has a result only after it ended', async () => {
  const lost = { code: 3, stdout: '{"publication":"unknown"}' };
  const refused = { code: 1, stdout: 'A recap has at most 80 characters.' };
  const queued = unconfirmed('queued');
  // The machine code refuses the question, and says nothing about the write.
  const retired = { error: { code: 'agent_forbidden', message: 'unknown child' } };
  const accepted = { receipt: 'accepted', result: { state: 'filed' } } as const;
  const no = { receipt: 'refused', error: { message: 'Too long.' } } as const;
  const uncertain = { ...queued, receipt: 'uncertain' } as const;
  for (const [first, answers, commands, result] of [
    [lost, [queued, unconfirmed('preparing'), accepted], 'write ask ask ask', '{"state":"filed"}'],
    [lost, [retired, null, accepted], 'write ask ask ask', '{"state":"filed"}'],
    [
      lost,
      [NEVER_ARRIVED, retired, uncertain],
      'write ask ask ask',
      'It is not known if this ran.',
    ],
    [{ code: null, stdout: '' }, [NEVER_ARRIVED, NEVER_ARRIVED], 'write ask ask write', 'filed'],
    [refused, [retired, NEVER_ARRIVED, NEVER_ARRIVED], 'write ask ask ask write', 'filed'],
    [refused, [no], 'write ask', 'A recap has at most 80 characters.'],
    // `panels` itself refused it.
    [
      refused,
      [NEVER_ARRIVED, NEVER_ARRIVED],
      'write ask ask',
      'A recap has at most 80 characters.',
    ],
  ] as const) {
    const left = [first];
    const kept: (Partial<IpcResponse> | null)[] = [...answers];
    const { ran, ask, saved, changed } = setup(
      () => {
        expect(saved()?.result).toBeUndefined();
        return left.shift() ?? { code: 0, stdout: 'filed' };
      },
      () => kept.shift()!,
    );
    expect(await ask('ticket propose', 'The count is 4.')).toContain(result);
    const asked = ran.map(({ args }) => (args[0] === 'retry' ? 'ask' : 'write')).join(' ');
    expect(asked).toBe(commands);
    expect(ran[0]!.args).toEqual(['ticket', 'propose', '--stage', 'needs_count']);
    expect(saved()?.result).toContain(result);
    expect(changed()).toBe(result !== refused.stdout);
  }
  for (const prefix of ['', 'panels ', 'staff ']) {
    const { ask, ran } = setup(() => ({ code: 0, stdout: 'filed' }));
    expect(await ask(prefix + 'ticket propose', 'Count.')).toBe('filed');
    expect(ran[0]!.args).toEqual(['ticket', 'propose', '--stage', 'needs_count']);
  }
  // A stop ends a command that still runs, and the write stays open.
  const stop = new AbortController();
  const { ask, saved } = setup(
    () => {
      stop.abort();
      return { code: 1, stdout: '' };
    },
    () => queued,
  );
  await expect(ask('ticket propose', 'The count is 4.', 1, stop.signal)).rejects.toThrow();
  expect(saved()).toEqual({ write_id: expect.any(String) });
});

// Risk: a merge takes a commit that nobody checked.
test('a merge takes one exact commit, also into the default branch', async () => {
  const [first, second] = ['a'.repeat(40), 'b'.repeat(40)];
  let stop: AbortController | undefined;
  let base = 'main';
  let state = 'OPEN';
  let head = first;
  let on_merge = () => {
    state = 'MERGED';
  };
  const { ran, ask, changed } = setup((args) => {
    if (args.includes('get-url'))
      return { code: 0, stdout: 'https://github.com/acorn-books/shop.git\n' };
    if (args[1] === 'view') stop?.abort();
    if (args[1] === 'view')
      return { code: 0, stdout: `${state} ${base} ${head}\n`, stderr: 'A note.\n' };
    on_merge();
    return { code: state === 'MERGED' ? 0 : 1, stdout: '', stderr: 'GitHub is busy.' };
  });
  for (const [command, read, write] of [
    ['code take lamps', 'fetch', 'merge'],
    ['code pull-request open lamps --base staging --title Lamps', 'list', 'create'],
  ] as const) {
    const cut = new AbortController();
    const local = setup((args) => {
      if (args.includes(read)) cut.abort();
      return {
        code: 0,
        stdout: args.includes('get-url') ? 'https://github.com/acorn-books/shop.git' : '',
      };
    });
    expect(await local.ask(command, read === 'list' ? 'Lamps.' : null, 1, cut.signal)).toContain(
      'did not run',
    );
    expect(local.ran.some(({ args }) => args.includes(write))).toBe(false);
  }
  const merges = () => ran.filter(({ args }) => args[1] === 'merge').map(({ args }) => args.at(-1));
  let place = 0;
  const merge = (option = '') => ask(`code pull-request merge 7${option}`, null, (place += 1));
  stop = new AbortController();
  expect(await ask('code pull-request merge 7', null, ++place, stop.signal)).toContain(
    'did not run',
  );
  expect(merges()).toEqual([]);
  stop = undefined;
  base = '';
  expect(await merge()).toMatch(/^Refused/);
  base = 'main';
  head = '';
  expect(await merge()).toMatch(/^Refused/);
  head = first;
  ran.length = 0;
  for (const wrong of ['aaaaaaa', 'A'.repeat(40), `${first}a`, 'main'])
    expect(await merge(` --head ${wrong}`)).toMatch(/^Refused/);
  expect(ran).toEqual([]);
  expect(await merge(` --head ${second}`)).toMatch(
    new RegExp(`^Nothing was merged.*${first} now, and not ${second}`),
  );
  expect(merges()).toEqual([]);

  // The branch moves between the look and the merge.
  const merge_now = on_merge;
  on_merge = () => {
    head = second;
  };
  expect(await merge()).toMatch(new RegExp(`^Nothing was merged.*${second} now, and not ${first}`));
  on_merge = () => {};
  expect(await merge()).toBe('Nothing was merged. GitHub said: GitHub is busy.');
  expect(changed()).toBe(false);
  const sent = new AbortController();
  on_merge = () => {
    sent.abort();
    merge_now();
  };
  expect(await ask(`code pull-request merge 7 --head ${second}`, null, ++place, sent.signal)).toBe(
    `It is merged into main, with the commit ${second}.`,
  );
  expect(changed()).toBe(true);
  expect(merges()).toEqual([first, second, second]);
  expect(await merge()).toContain(`already merged into main, with the commit ${second}.`);
  expect(await merge(` --head ${first}`)).toContain('So something else was merged.');
  expect(merges()).toHaveLength(3);
});

// Risk: a request does something that its table does not name.
test('a request cannot leave its table or its artifacts', async () => {
  const { root, artifacts, ran, ask, changed } = setup(() => ({ code: 0, stdout: 'ran' }));
  mkdirSync(join(artifacts, 'folder'));
  for (const [command, text] of [
    ['credential list', null],
    ['ticket propose --body-file /etc/hostname', 'x'],
    ['ticket propose --stage needs_other', 'x'],
    ['send-message --owner --file /etc/hostname', 'x'],
    ['send-message --owner --file artifacts/x --file ../x', 'x'],
    ['ticket propose', '![x](artifacts/../other.png)'],
    ['ticket propose', '![x](artifacts/%2e%2e/other.png)'],
    ['ticket propose', '<img src="artifacts/&#46;&#46;/other.png">'],
    ['ticket create', '{"title":"x","workflow":{"stages":[{"design":{"html":"@x.html"}}]}}'],
    ['ticket create', '{"workflow":{"stages":[{"\\u0064esign":{"html":"x"}}]}}'],
    ['ticket create', '{"title":"artifacts/\\u002e\\u002e/other.png"}'],
    ['ticket create', '["x"]'],
    ['recap', `artifacts/%${'25'.repeat(5000)}2e./other.png`],
    ['ticket list --search "a\0b"', null],
    [`ticket propose --read-note ${'9'.repeat(200_000)}`, 'x'],
    ['file put folder', 'x'],
    ['file get /etc/hostname', null],
    ['file put ../other', 'x'],
    ['code take --upload-pack=x', null],
    ['code pull-request merge --admin', null],
  ] as const)
    expect(await ask(command, text, ran.length + Math.random()), command).toMatch(/^Refused/);
  expect(ran).toEqual([]);
  expect(changed()).toBe(false);
  expect(await ask('file put page.html', '<p>One', 2)).toContain('artifacts/page.html');
  expect(changed()).toBe(true);
  await ask('file add page.html 2', ' two</p>', 3);
  await ask('file add page.html 2', ' 2</p>', 4);
  expect(readFileSync(join(artifacts, 'page.html'), 'utf8')).toBe('<p>One 2</p>');
  await ask('file put page.html', 'New', 7);
  expect(await ask('file add page.html 3', ' end', 8)).toContain('part 2 is missing');
  expect(readFileSync(join(artifacts, 'page.html'), 'utf8')).toBe('New');
  await ask('ticket create', '{"title":"One", "title":"T\\u0077o"}', 6);
  expect(ran.splice(0).map(({ input }) => input)).toEqual(['{"title":"Two"}']);
  symlinkSync(join(root, 'chat'), join(artifacts, 'out'));
  expect(await ask('ticket propose', '![x](artifacts/out/record.json)', 5)).toMatch(/^Refused/);
  expect(ran).toEqual([]);
});

test('a binary file travels both ways outside the text budget and attaches by its saved name', async () => {
  const { root, artifacts, open } = setup(() => {
    throw Error('unexpected command');
  });
  const remote = join(root, 'remote.git');
  const path = join(root, 'original');
  const bytes = Buffer.alloc(210000, 255);
  bytes[0] = 0;
  writeFileSync(path, bytes);
  execFileSync('git', ['init', '-q', '--bare', remote]);
  let privacy = 'false';
  const calls: string[][] = [];
  const settings = join(root, 'personal.gitconfig');
  writeFileSync(settings, '[commit]\n gpgSign = true\n[gpg]\n program = missing-test-signer\n');
  const worker = open(async (program, args, { environment } = {}) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (program === 'gh') return ok(args[1] === 'user' ? 'example' : privacy);
    if (program === 'staff') {
      calls.push([...args]);
      return ok(args[0] === 'file' ? JSON.stringify({ path }) : 'done');
    }
    const local = args.map((arg) =>
      arg === 'https://github.com/example/regular-staff-answers.git' ? remote : arg,
    );
    return ok(
      execFileSync('git', local, {
        env: { ...process.env, GIT_CONFIG_GLOBAL: settings, ...environment },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  });
  let place = 0;
  const ask = (command: string, text: string | null = null) =>
    worker.run_request(
      { command, text },
      ++place,
      async () => 'needs_count',
      new AbortController().signal,
    );
  expect(await ask('file get /files/test')).toContain('public');
  privacy = 'true';
  const instruction = await ask('file get /files/test');
  const ref = instruction.match(/refs\/heads\/trial\/files-[a-f0-9-]+/)![0];
  const commit = execFileSync('git', ['-C', remote, 'rev-parse', ref], { encoding: 'utf8' }).trim();
  const download = instruction.match(/file received ([a-f0-9-]+)/)![1]!;
  expect(await ask('file received ' + download)).toContain('Removed');
  expect(execFileSync('git', ['-C', remote, 'branch', '--list'], { encoding: 'utf8' })).toBe('');
  const offer = await ask('file upload photo.png');
  const id = offer.match(/file receive ([a-f0-9-]+)/)![1]!;
  execFileSync('git', ['-C', remote, 'branch', 'trial/files-' + id, commit]);
  expect(await ask('file receive ' + id + ' ' + '0'.repeat(40))).toContain('another commit');
  expect(await ask('file receive ' + id + ' ' + commit)).toContain('Saved artifacts/photo.png');
  expect(readFileSync(join(artifacts, 'photo.png')).equals(bytes)).toBe(true);
  await ask('file put note.html', '<p>Ferry</p>');
  await ask('send-message --owner --file artifacts/photo.png --file artifacts/note.html', 'Files');
  expect(calls.at(-1)).toEqual([
    'send-message',
    '--owner',
    '--file',
    join(artifacts, 'photo.png'),
    '--file',
    join(artifacts, 'note.html'),
  ]);
  expect(await ask('ticket propose', '![Photo](artifacts/photo.png)')).toBe('done');
});
