import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { create_maker } from './maker.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** The lines are those of codex-cli 0.180.0. The words of the message choose what it does. */
const CODEX = `#!${process.execPath}
let text = '';
const say = (event) => console.log(JSON.stringify(event));
const answer = (words, phase) =>
  say({ type: 'item.completed', item: { type: 'agent_message', text: words, phase } });
const fail = (words) => { console.error('Error: ' + words); process.exit(1); };
process.stdin.on('data', (part) => (text += part)).on('end', () => {
  const git = require('node:child_process').spawnSync('git', ['remote', 'get-url', 'origin']);
  if (git.status === 0) fail('This is the project of a folder above.');
  if (text === 'busy') fail('remote thread already has an active turn');
  if (text === 'unknown') fail('thread/resume failed: mutation outcome unknown; request outcome may be unknown');
  if (text === 'signed out') fail('Sign in with ChatGPT and reopen Codex to use Cloud.');
  if (text === 'other form') return console.log('{"kind":"started"}');
  say({ type: 'thread.started', thread_id: 'task' });
  say({ type: 'turn.started' });
  if (text === 'no words') return say({ type: 'turn.completed', usage: {} });
  answer('I look first.', 'commentary');
  if (text === 'cut') return process.kill(process.pid, 'SIGKILL');
  if (text === 'limit') { say({ type: 'turn.failed', error: { message: 'No plan left.' } }); process.exit(1); }
  if (text === 'long') return setInterval(() => {}, 1000);
  answer(process.argv.slice(2).join(' '), 'final_answer');
  say({ type: 'turn.completed', usage: {} });
});
`;
function maker() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codex-cloud-')));
  roots.push(folder);
  mkdirSync(join(folder, 'empty'));
  execFileSync('git', ['init', '--quiet', folder]);
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', 'https://github.com/a/b.git']);
  const executable = join(folder, 'codex');
  writeFileSync(executable, CODEX);
  chmodSync(executable, 0o755);
  return create_maker({
    ...{ executable, folder, model: 'small', effort: 'low' },
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    ask_home: async () => ({ state: 'not_sent' }),
    repository: async () => null,
  });
}

test('a start gives the task, and each message gives its own answer', async () => {
  const codex = maker();
  expect(await codex.start('name')).toEqual({ state: 'started', task: 'task' });
  expect(await codex.send('task', 1, 'words')).toEqual({ state: 'sent' });
  expect(await codex.read('task', 1)).toEqual({
    state: 'ended',
    answer: 'exec resume --cloud --json --skip-git-repo-check task -',
  });
  // A new program did not hear the answer.
  expect(await maker().read('task', 1)).toEqual({ state: 'lost' });
});

// Risk: a message that did not arrive counts as sent, or a lost answer counts as an answer.
test('each end of Codex without an answer has its own meaning', async () => {
  const codex = maker();
  const send = (text: string) => codex.send('task', 1, text);
  expect(await send('busy')).toEqual({ state: 'busy' });
  expect(await send('unknown')).toEqual({ state: 'unknown' });
  expect(await send('signed out')).toMatchObject({
    state: 'refused',
    words: expect.stringContaining('Sign in with ChatGPT'),
  });
  expect(await send('other form')).toEqual({ state: 'changed' });
  expect(await send('cut')).toEqual({ state: 'sent' });
  expect(await codex.read('task', 1)).toEqual({ state: 'lost' });
  expect(await send('limit')).toEqual({ state: 'sent' });
  expect(await codex.read('task', 1)).toEqual({
    state: 'failed',
    words: 'Codex Cloud refused: No plan left.',
  });
  expect(await send('no words')).toEqual({ state: 'sent' });
  expect(await codex.read('task', 1)).toEqual({ state: 'changed' });
  // The next prompt sends the message again.
  expect(await codex.read('task', 1)).toEqual({ state: 'lost' });
  // A message after a stop does not wait for the turn before.
  expect(await send('long')).toEqual({ state: 'sent' });
  const stopped = codex.read('task', 1);
  await codex.stop('task');
  expect(await stopped).toEqual({ state: 'lost' });
});
