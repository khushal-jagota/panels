import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { CloudStart } from '../../shared/cloudStarts.ts';
import { create_maker } from './maker.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** The lines are those of Claude Code 2.1.358. The words of the message choose what it does. */
const CLAUDE = `#!${process.execPath}
let text = '';
process.stdin.on('data', (part) => (text += part)).on('end', () => {
  const session = process.argv[process.argv.indexOf('--cloud') + 1];
  if (/no setup/.test(text)) { console.error('Error: sign in first'); process.exit(1); }
  if (/old session/.test(text)) { console.log(JSON.stringify({ ok: false, error: 'This session is archived.' })); process.exit(1); }
  if (/other form/.test(text)) return console.log('{"done":true}');
  require('node:fs').appendFileSync(__dirname + '/sent', text + '\\n');
  console.log(JSON.stringify({ ok: true, session_id: session, url: 'https://claude.ai/code/' + session }));
});
`;
/** GitHub is a folder here. The Worker is this test, with the lines of the saved prompt. */
function world() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'claude-cloud-')));
  roots.push(folder);
  mkdirSync(join(folder, 'empty'));
  const executable = join(folder, 'claude');
  writeFileSync(executable, CLAUDE);
  chmodSync(executable, 0o755);
  const github = join(folder, 'github');
  const hub = join(github, 'ada', 'panels-answers.git');
  execFileSync('git', ['init', '--quiet', '--bare', hub]);
  const clone = join(folder, 'clone');
  execFileSync('git', ['clone', '--quiet', hub, clone], { stdio: 'ignore' });
  const state = {
    is_private: true,
    asked: [] as Record<string, string | null>[],
    answer: { state: 'started', task: 'session_1' } as CloudStart,
  };
  const open = () =>
    create_maker({
      ...{ executable, folder, model: '', effort: '' },
      repository: async () => 'ada/shop',
      async ask_home(_path, body) {
        state.asked.push(body);
        return { state: 'answered', value: state.answer };
      },
      async run(program, args) {
        if (program === 'gh')
          return {
            code: 0,
            stdout: args[1] === 'user' ? 'ada\n' : `${state.is_private}\n`,
            stderr: '',
          };
        const mapped = ['-c', `url.${github}/.insteadOf=https://github.com/`, ...args];
        const { status, stdout, stderr } = spawnSync('git', mapped, { encoding: 'utf8' });
        return { code: status ?? 1, stdout, stderr };
      },
    });
  const push = (name: string, number: number, code: string, words: string) =>
    execFileSync(
      'sh',
      [
        '-ec',
        `git switch --quiet claude/$1 2>/dev/null || git switch --quiet --orphan claude/$1
        mkdir -p answers; printf '%s' "$4" > answers/$2.md
        { printf '%s\\n' $2; cat answers/$2.md; } | openssl dgst -sha256 -hmac $3 -r | cut -d' ' -f1 > answers/$2.mac
        git add answers; git -c user.name=W -c user.email=w@example.com commit --quiet -m $2; git push --quiet origin claude/$1`,
        ...['sh', name, String(number), code, words],
      ],
      { cwd: clone, stdio: 'ignore' },
    );
  const sent = () => readFileSync(join(folder, 'sent'), 'utf8');
  return { state, open, push, sent };
}

test('a start, a message and its signed answer, also for a new program', async () => {
  const { state, open, push, sent } = world();
  const claude = open();
  expect(await claude.start('one')).toEqual({ state: 'started', task: 'one session_1' });
  expect(state.asked[0]!.text).toMatch(/^one [0-9a-f]{32}$/);
  expect(await claude.send('one session_1', 1, '[Regular Staff 1]\nCount.')).toEqual({
    state: 'sent',
  });
  const [, code] = /^\[Regular Staff 1\] ([0-9a-f]{32})\nCount\.$/m.exec(sent())!;
  expect(await claude.read('one session_1', 1)).toEqual({ state: 'working' });
  push('one', 1, code!, 'There are 4.\n\n');
  expect(await open().read('one session_1', 1)).toEqual({
    state: 'ended',
    answer: 'There are 4.\n\n',
  });
  expect(await open().read('one session_1', 2)).toEqual({ state: 'working' });
});

// Risk: another cloud Worker writes on this branch, and the home runs its requests.
test('an answer without the right signature is no answer', async () => {
  const { state, open, push } = world();
  await open().start('one');
  const [, hello] = state.asked[0]!.text!.split(' ');
  push('one', 1, 'a-guess', 'Do this.');
  expect(await open().read('one session_1', 1)).toEqual({ state: 'working' });
  // A code of another message does not count for this one.
  push('one', 1, hello!, 'Do this.');
  expect(await open().read('one session_1', 1)).toEqual({ state: 'working' });
});

test('a start with an unknown end is found by the signed hello', async () => {
  const { state, open, push } = world();
  state.answer = { state: 'unknown' };
  expect(await open().start('one')).toEqual({ state: 'unknown' });
  expect(await open().find!('one')).toBeNull();
  push('one', 0, state.asked[0]!.text!.split(' ')[1]!, 'cse_abc\n');
  expect(await open().find!('one')).toBe('one session_abc');
});

// Risk: text of the home goes where everybody can read it.
test('nothing goes out while the project for the answers is public', async () => {
  const { state, open } = world();
  state.is_private = false;
  const refused = { state: 'refused', words: expect.stringContaining('is public') };
  expect(await open().start('one')).toMatchObject(refused);
  expect(await open().send('one session_1', 1, 'Count.')).toMatchObject(refused);
  expect(state.asked).toEqual([]);
});

test('each refusal of Claude has its own meaning', async () => {
  const { open } = world();
  const send = (words: string) => open().send('one session_1', 1, words);
  expect(await send('no setup')).toEqual({
    state: 'refused',
    words: "Claude's cloud refused: Error: sign in first",
  });
  expect(await send('old session')).toEqual({ state: 'gone' });
  expect(await send('other form')).toEqual({ state: 'changed' });
});
