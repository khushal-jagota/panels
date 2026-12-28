/**
 * Claude's cloud: the home starts the scheduled task of the Project, `claude -p --cloud` sends each
 * message, and the Worker pushes each answer to a private project that holds only answers.
 */
import { execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import { CLOUD_START_PATH } from '../../executor/service_calls.ts';
import type { CloudStart } from '../../shared/cloudStarts.ts';
import { maker_environment, type Maker, type MakerOptions } from '../makers_cloud/contracts.ts';

const LABEL = "Claude's cloud";
const ANSWERS = 'panels-answers';
const ANSWERS_REF = 'refs/answers';
const ANSWER_BYTES = 1024 * 1024;
const SEND_MS = 90_000;
const WORDS_CHARACTERS = 2_000;
const MINUTE_MS = 60_000;
const refused = (words: string) => ({ state: 'refused', words }) as const;

const session_page = (session: string) => `https://claude.ai/code/${session}`;
/** Our record keeps one text for a task: its name, which names the branch, and its session. */
const parts_of = (task: string) => {
  const [name, session] = task.split(' ') as [string, string];
  return { name, session };
};
/** The Worker signs with a code that only its messages have, so no other task can answer for it. */
export const signature = (code: string, number: number, answer: string) =>
  createHmac('sha256', code).update(`${number}\n${answer}`).digest('hex');

export function create_maker(options: MakerOptions): Maker {
  const { executable, folder, run, ask_home, repository } = options;
  const answers = join(folder, 'answers.git');
  let owner: string | null = null;
  let card: string | null = null;
  /** Why the last look at the answers failed. */
  let problem = '';

  function secret(): string {
    const file = join(folder, 'secret');
    try {
      writeFileSync(file, randomBytes(32).toString('hex'), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    return readFileSync(file, 'utf8');
  }
  /** A message that goes again has the same code. */
  const code_of = (name: string, number: number) =>
    createHmac('sha256', secret()).update(`${name} ${number}`).digest('hex').slice(0, 32);

  async function answers_owner(): Promise<string | null> {
    if (owner === null) {
      const { code, stdout } = await run('gh', ['api', 'user', '--jq', '.login']);
      if (code === 0 && stdout.trim()) owner = stdout.trim();
    }
    return owner;
  }
  /** What must change before anything can go to Claude, or null. */
  async function not_private(): Promise<string | null> {
    const login = await answers_owner();
    if (login === null)
      return 'GitHub did not say which account this project uses. Connect GitHub in Settings, then try again.';
    const { code, stdout, stderr } = await run('gh', [
      ...['api', `repos/${login}/${ANSWERS}`, '--jq', '.private'],
    ]);
    if (code === 0 && stdout.trim() === 'true') return null;
    if (code === 0) return `The project ${ANSWERS} is public. Make it private, then try again.`;
    return /404/.test(stderr)
      ? `GitHub has no project ${login}/${ANSWERS}. Make it as a private project, then try again.`
      : `GitHub did not say if ${ANSWERS} is private. Try again later.`;
  }
  const program = (args: readonly string[], input: string) =>
    new Promise<{ code: number | null; stdout: string; words: string }>((resolve) => {
      const child = execFile(
        executable,
        args,
        { cwd: join(folder, 'empty'), env: maker_environment(), timeout: SEND_MS },
        (error, stdout, stderr) =>
          resolve({
            code: child.exitCode,
            stdout,
            words: (stderr || stdout || error?.message || '').trim().slice(-WORDS_CHARACTERS),
          }),
      );
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
    });
  async function say(session: string, text: string): ReturnType<Maker['send']> {
    const wrong = await not_private();
    if (wrong) return refused(wrong);
    const { code, stdout, words } = await program(
      ['-p', '--cloud', session, '--output-format', 'json'],
      text,
    );
    if (code === null) return { state: 'unknown' };
    let answer: unknown;
    try {
      answer = JSON.parse(stdout);
    } catch {
      return code === 0 ? { state: 'changed' } : refused(`${LABEL} refused: ${words}`);
    }
    if (!is_record(answer) || typeof answer.ok !== 'boolean') return { state: 'changed' };
    if (answer.ok) return { state: 'sent' };
    const why = typeof answer.error === 'string' ? answer.error : JSON.stringify(answer);
    if (/archived|not.?found/i.test(why)) return { state: 'gone' };
    return refused(`${LABEL} refused: ${why.slice(0, WORDS_CHARACTERS)}`);
  }
  /** The signed answer to a message, or null while there is none. */
  async function answer_to(name: string, number: number): Promise<string | null> {
    problem = '';
    const login = await answers_owner();
    const git = (...args: readonly string[]) => run('git', ['--git-dir', answers, ...args]);
    await run('git', ['init', '--quiet', '--bare', answers]);
    const { code, stderr } = await git(
      ...['fetch', '--quiet', '--no-tags', '--depth=1', '--no-write-fetch-head'],
      `https://github.com/${login}/${ANSWERS}.git`,
      `+refs/heads/claude/${name}:${ANSWERS_REF}`,
    );
    if (code !== 0) {
      if (!/couldn't find remote ref/i.test(stderr)) problem = stderr.trim();
      return null;
    }
    const file = (ending: string) => `${ANSWERS_REF}:answers/${number}.${ending}`;
    const [signed, size] = await Promise.all([
      git('cat-file', 'blob', file('mac')),
      git('cat-file', '-s', file('md')),
    ]);
    if (signed.code !== 0 || size.code !== 0) return null;
    if (Number(size.stdout) > ANSWER_BYTES) {
      problem = `The answer is larger than ${ANSWER_BYTES / 1024 / 1024} MB.`;
      return null;
    }
    const { stdout } = await git('cat-file', 'blob', file('md'));
    if (signed.stdout.trim() === signature(code_of(name, number), number, stdout)) return stdout;
    problem = 'The answer has a wrong signature.';
    return null;
  }
  return {
    label: LABEL,
    rules: `Your answer to a message is the file that you sign and push to ${ANSWERS}, as the instructions of this session say. End it with the block when you need a command.
Give each branch of the work project a name that starts with claude/.`,
    async start(name) {
      if ((await repository()) === null)
        return refused(`${LABEL} needs a Ticket whose project is on GitHub.`);
      const wrong = await not_private();
      if (wrong) return refused(wrong);
      const asked = await ask_home(CLOUD_START_PATH, { text: `${name} ${code_of(name, 0)}`, card });
      if (asked.state === 'refused') return asked;
      if (asked.state === 'not_sent') return { state: 'waits' };
      if (asked.state === 'no_answer') return { state: 'unknown' };
      const started = asked.value as CloudStart;
      if (started.state === 'started') return { state: 'started', task: `${name} ${started.task}` };
      if (started.state !== 'waits') return started;
      card = started.card;
      return {
        state: 'waits',
        words: `${LABEL} needs a scheduled task for this project. Save its address and its token in the card. Then the work starts by itself.`,
      };
    },
    /** The answer to the hello is the ID of the session. */
    async find(name) {
      const answer = await answer_to(name, 0);
      const id = /^(?:cse|session)_(\w+)$/.exec(answer?.trim() ?? '')?.[1];
      return id ? `${name} session_${id}` : null;
    },
    async send(task, number, text) {
      const { name, session } = parts_of(task);
      const code = code_of(name, number);
      return await say(
        session,
        text.replace(/^.*/, (line) => `${line} ${code}`),
      );
    },
    async read(task, number) {
      const answer = await answer_to(parts_of(task).name, number);
      return answer === null ? { state: 'working' } : { state: 'ended', answer };
    },
    look_again_ms(since) {
      if (since < MINUTE_MS) return 3_000;
      return since < 10 * MINUTE_MS ? since / 20 : 3 * MINUTE_MS;
    },
    async remind(task, number) {
      const { name, session } = parts_of(task);
      const why = problem;
      await say(
        session,
        `[Regular Staff ${number}, sent again] ${code_of(name, number)}\nYour answer to message ${number} did not arrive. Push it when it is ready.`,
      );
      return `No answer yet. The work is at ${session_page(session)}. I look each 3 minutes.${why ? ` The last look failed: ${why}` : ''}`;
    },
    // Claude gives a program no stop. The next message waits for the end of the turn.
    async stop() {},
  };
}
