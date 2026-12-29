/**
 * Claude's cloud: a scheduled task starts a session, `claude -p --cloud` sends each message, and the
 * Worker pushes each answer to a private project that holds only answers.
 */
import { execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import { maker_environment, type Maker, type MakerOptions } from '../makers_cloud/contracts.ts';
import { claude_code_tools, start_session, type CallTool } from './scheduled_task.ts';

/** The words of Claude Code 2.1.354. A network error can hold "not found" too. */
const GONE = /^Session not found: | is archived and cannot accept new messages/;
const LABEL = "Claude's cloud";
const ANSWERS = 'regular-staff-answers';
const ANSWERS_REF = 'refs/answers';
const ANSWER_BYTES = 1024 * 1024;
const SEND_MS = 90_000;
const WORDS_CHARACTERS = 2_000;
const MINUTE_MS = 60_000;
const QUESTION = {
  title: 'Claude in the cloud',
  question: 'May Regular Staff start Claude in the cloud with your account?',
  yes: 'Yes, start Claude in the cloud',
  yes_means: `It does this for each Ticket that you or your agents give to Claude's cloud. It uses your Claude plan. For each project and model, it makes one scheduled task in your Claude account. The task is switched off and never starts by itself. A Worker there can push code to that project, and Regular Staff does not ask you before a push. The answers go through a private project ${ANSWERS} on your GitHub. Each cloud Worker can read the answers of all your cloud Workers there.`,
  no: 'No',
} as const;
const RULES = `Two projects are on your computer: the work project, and ${ANSWERS}, which is only for your answers. The first line of each message is [Regular Staff N] NAME CODE. NAME stays the same, and CODE is new for each message. Never write a CODE into a file, a commit or an answer.

Answer each message in this way:
1. In your clone of ${ANSWERS}, work on the branch claude/NAME. Make it one time with git switch --orphan claude/NAME.
2. If answers/N.md exists there, push the branch again and stop. Do no work twice.
3. Do the work of the message. Commit and push your code before you answer, because this computer can disappear.
4. Write your whole answer to answers/N.md, also the \`panels\` block at its end. Only this file reaches the home.
5. Sign it: { printf '%s\\n' N; cat answers/N.md; } | openssl dgst -sha256 -hmac CODE -r | cut -d' ' -f1 > answers/N.mac
6. Commit the two files and push the branch with a normal git push. Never use force. Then end your turn.

Never open a pull request in ${ANSWERS}. Never read or change a branch of another task there. Give each branch of the work project a name that starts with claude/.`;
const refused = (words: string) => ({ state: 'refused', words }) as const;

const session_page = (session: string) =>
  `https://claude.ai/code/${session.replace(/^cse_/, 'session_')}`;
/** Our record keeps one text for a task: its name, which names the branch, and its session. */
const parts_of = (task: string) => {
  const [name, session] = task.split(' ') as [string, string];
  return { name, session };
};
/** The Worker signs with a code that only its messages have, so no other task can answer for it. */
export const signature = (code: string, number: number, answer: string) =>
  createHmac('sha256', code).update(`${number}\n${answer}`).digest('hex');

export function create_claude(
  { executable, folder, run, ask_person, repository, model }: MakerOptions,
  call: CallTool,
): Maker {
  /** The folder of all conversations of this program. The yes of the person counts for all. */
  const shared = join(folder, '..', '..');
  const agreed = join(shared, 'agreed');
  const answers = join(folder, 'answers.git');
  let owner: string | null = null;
  let no_gh = false;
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
      const { code, stdout, stderr } = await run('gh', ['api', 'user', '--jq', '.login']);
      no_gh = /\bENOENT\b/.test(stderr);
      if (code === 0 && stdout.trim()) owner = stdout.trim();
    }
    return owner;
  }
  /** What must change before anything can go to Claude, or null. */
  async function not_private({ make }: { make: boolean }): Promise<string | null> {
    const login = await answers_owner();
    if (login === null)
      return no_gh
        ? 'The program `gh` is missing on the machine of this Ticket. Install the GitHub CLI there, then try again.'
        : 'GitHub did not say which account this project uses. Connect GitHub in Settings, then try again.';
    const { code, stdout, stderr } = await run('gh', [
      ...['api', `repos/${login}/${ANSWERS}`, '--jq', '.private'],
    ]);
    if (code === 0 && stdout.trim() === 'true') return null;
    if (code === 0) return `The project ${ANSWERS} is public. Make it private, then try again.`;
    if (!/404/.test(stderr)) return `GitHub did not say if ${ANSWERS} is private. Try again later.`;
    if (!make) return `The project ${login}/${ANSWERS} is gone. Restart the Worker.`;
    const made = await run('gh', [
      ...['repo', 'create', `${login}/${ANSWERS}`, '--private', '--add-readme'],
      ...['--description', 'The answers of cloud Workers in Regular Staff'],
    ]);
    // Another Ticket can make it at the same moment, so a failure looks again too.
    const wrong = await not_private({ make: false });
    return wrong && made.code !== 0
      ? `GitHub did not make the private project ${ANSWERS}: ${made.stderr.trim()}`
      : wrong;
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
    const wrong = await not_private({ make: false });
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
    if (GONE.test(why)) return { state: 'gone' };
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
    rules: RULES,
    async cannot_start() {
      if ((await repository()) === null)
        return `${LABEL} needs a Ticket whose project is on GitHub.`;
      if (!existsSync(agreed)) {
        if (!(await ask_person(QUESTION)))
          return 'You did not agree that Regular Staff starts Claude in the cloud, so nothing started. Write a message to see the question again.';
        writeFileSync(agreed, '');
      }
      return await not_private({ make: true });
    },
    async start(name) {
      const projects = [await repository(), `${await answers_owner()}/${ANSWERS}`];
      const started = await start_session(
        { model, projects: projects.map((project) => `https://github.com/${project}`) },
        { call, saved: shared },
      );
      return started.state === 'started'
        ? { state: 'started', task: `${name} ${started.task}` }
        : started;
    },
    async send(task, number, text) {
      const { name, session } = parts_of(task);
      const code = code_of(name, number);
      return await say(
        session,
        text.replace(/^.*/, (line) => `${line} ${name} ${code}`),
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
      const asked = await say(
        session,
        `[Regular Staff ${number}, sent again] ${name} ${code_of(name, number)}\nYour answer to message ${number} did not arrive. Push it when it is ready.`,
      );
      if (asked.state === 'gone' || asked.state === 'refused' || asked.state === 'changed')
        return asked;
      const words = `No answer yet. The work is at ${session_page(session)}. I look each 3 minutes.${why ? ` The last look failed: ${why}` : ''}`;
      return { state: 'reminded', words };
    },
    // Claude gives a program no stop. The next message waits for the end of the turn.
    async stop() {},
  };
}
export const create_maker = (options: MakerOptions) =>
  create_claude(options, claude_code_tools(options.executable, join(options.folder, 'empty')));
