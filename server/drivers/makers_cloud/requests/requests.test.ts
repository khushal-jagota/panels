import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { open_record } from '../record/index.ts';
import { read_requests } from './read.ts';
import { create_requests, type RunProgram } from './run.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup(answer: (args: readonly string[]) => { code: number; stdout: string }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-requests-')));
  roots.push(root);
  const artifacts = join(root, 'artifacts');
  const folder = join(root, 'chat');
  mkdirSync(artifacts);
  mkdirSync(folder);
  const ran: { program: string; args: readonly string[]; write_id?: string }[] = [];
  const run: RunProgram = async (program, args, { environment } = {}) => {
    ran.push({ program, args, write_id: environment?.PANELS_WRITE_ID });
    return { stderr: '', ...answer(args) };
  };
  const open = () => {
    const record = open_record(folder);
    return create_requests({
      ...{ record, run, artifacts, folder, checkout: root },
      forget_answer: async () => {},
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
  const ask = (command: string, words: string | null = null, place = 1) =>
    open().run_request({ command, text: words }, place, 'needs_count');
  return { root, artifacts, folder, ran, ask };
}
const block = (value: unknown) => '```panels\n' + JSON.stringify(value) + '\n```';

// Risk: text of the cloud runs as something else than the Worker asked, or for another message.
test('only a correct last block for this message gives requests', () => {
  const calls = [{ command: 'recap', text: 'Done.\n```panels\n{}\n```' }];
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
  const unconfirmed = (publication: string) => ({
    code: 3,
    stdout: JSON.stringify({ publication }),
  });
  for (const arrived of [true, false]) {
    let cut = true;
    const { ran, ask } = setup((args) => {
      if (cut) throw new Error('The program stopped.');
      if (args[0] === 'executor' && !arrived) return unconfirmed('unknown');
      return { code: 0, stdout: 'sent' };
    });
    await expect(ask('send-message --owner', 'Hello.')).rejects.toThrow('stopped');
    cut = false;
    expect(await ask('send-message --owner', 'Hello.')).toBe('sent');
    expect(await ask('send-message --owner', 'Hello.')).toBe('sent');
    expect(ran.map(({ args }) => args[0])).toEqual([
      'send-message',
      'executor',
      ...(arrived ? [] : ['send-message']),
    ]);
    const id = ran[0]!.write_id;
    expect(id).toBeTruthy();
    expect(ran[1]!.args[2]).toBe(id);
    if (!arrived) expect(ran[2]!.write_id).toBe(id);
  }
});

test('a write with an unknown end does not run again, and the Worker sees the state', async () => {
  const { ran, ask } = setup((args) =>
    args[1] === 'show'
      ? { code: 0, stdout: 'proposal: null' }
      : { code: 3, stdout: '{"publication":"queued"}' },
  );
  expect(await ask('ticket propose', 'The count is 4.')).toContain('proposal: null');
  expect(ran.map(({ args }) => args.slice(0, 2).join(' '))).toEqual([
    'ticket propose',
    'executor retry',
    'executor retry',
    'ticket show',
  ]);
  expect(ran[0]!.args).toEqual(['ticket', 'propose', '--stage', 'needs_count']);
});

// Risk: a cloud Worker merges into the default branch without the User's yes.
test('a merge into the default branch is refused, and another one goes on', async () => {
  let base = 'main';
  const { ran, ask } = setup((args) => {
    if (args.includes('get-url'))
      return { code: 0, stdout: 'https://github.com/acorn-books/shop.git\n' };
    if (args[0] === 'repo') return { code: 0, stdout: 'main\n' };
    return { code: 0, stdout: `OPEN into ${base}\n` };
  });
  const merges = () => ran.filter(({ args }) => args[1] === 'merge').length;
  expect(await ask('code pull-request merge 7')).toContain('Ask your Manager to merge this.');
  expect(merges()).toBe(0);
  base = 'feature/lamps';
  await ask('code pull-request merge 7', null, 2);
  expect(merges()).toBe(1);
});

// Risk: a request does something that its table does not name.
test('a request cannot leave its table or its artifacts', async () => {
  const { root, artifacts, ran, ask } = setup(() => ({ code: 0, stdout: 'ran' }));
  for (const [command, text] of [
    ['credential list', null],
    ['ticket propose --body-file /etc/hostname', 'x'],
    ['ticket propose --stage needs_other', 'x'],
    ['send-message --owner --file /etc/hostname', 'x'],
    ['ticket propose', '![x](artifacts/../other.png)'],
    ['ticket propose', '![x](artifacts/%2e%2e/other.png)'],
    ['ticket propose', '<img src="artifacts/&#46;&#46;/other.png">'],
    ['ticket create', '{"title":"x","workflow":{"stages":[{"design":{"html":"@x.html"}}]}}'],
    ['file get /etc/hostname', null],
    ['file put ../other', 'x'],
    ['code take --upload-pack=x', null],
    ['code pull-request merge --admin', null],
  ] as const)
    expect(await ask(command, text, ran.length + Math.random()), command).toMatch(/^Refused/);
  expect(ran).toEqual([]);
  expect(await ask('file put page.html', '<p>One', 2)).toContain('artifacts/page.html');
  await ask('file add page.html 2', ' two</p>', 3);
  await ask('file add page.html 2', ' 2</p>', 4);
  expect(readFileSync(join(artifacts, 'page.html'), 'utf8')).toBe('<p>One 2</p>');
  symlinkSync(join(root, 'chat'), join(artifacts, 'out'));
  expect(await ask('ticket propose', '![x](artifacts/out/record.json)', 5)).toMatch(/^Refused/);
  expect(ran).toEqual([]);
});
