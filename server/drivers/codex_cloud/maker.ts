/** Codex Cloud through `codex exec --cloud`, one process for each turn. */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import type { Maker, MakerOptions } from '../makers_cloud/contracts.ts';

const HELLO = 'This is a hello. Do no work and run no command. Answer only: ready';
const WORDS_CHARACTERS = 2_000;
const STOP_MS = 10_000;

interface Turn {
  readonly child: ChildProcess;
  /** Codex sent the message. False: the process ended before that. */
  readonly began: Promise<boolean>;
  readonly end: Promise<End>;
}
interface End {
  readonly task: string | null;
  readonly answer: string | null;
  /** Codex says that the turn itself failed. */
  readonly failed: string | null;
  readonly completed: boolean;
  /** Null: a signal ended the process. */
  readonly code: number | null;
  readonly words: string;
}
const message_of = (event: Record<string, unknown>): string => {
  const error = is_record(event.error) ? event.error : event;
  return typeof error.message === 'string' ? error.message : JSON.stringify(event);
};

export function create_maker(options: MakerOptions): Maker {
  const { executable, folder, run, repository, model, effort } = options;
  let live: (Turn & { readonly number: number }) | null = null;
  process.on('exit', () => live?.child.kill('SIGKILL'));

  function open_turn(args: readonly string[], cwd: string, text: string): Turn {
    const child = spawn(executable, ['exec', ...args, '-'], {
      cwd,
      env: {
        // The identity of the Ticket is only for `panels`.
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !name.startsWith('PLAN_')),
        ),
        // Without a project, Codex would take the one of a folder above.
        GIT_CEILING_DIRECTORIES: folder,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let task: string | null = null;
    let answer: string | null = null;
    let failed: string | null = null;
    let completed = false;
    let words = '';
    const add = (more: string) => {
      words = `${words}${more}`.slice(-WORDS_CHARACTERS);
    };
    let begin!: (began: boolean) => void;
    const began = new Promise<boolean>((resolve) => {
      begin = resolve;
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return add(`${line}\n`);
      }
      if (!is_record(event)) return;
      const { type, item } = event;
      if (type === 'thread.started' && typeof event.thread_id === 'string') task = event.thread_id;
      else if (type === 'turn.started') begin(true);
      // Notes on the way come before the answer.
      else if (type === 'item.completed' && is_record(item) && item.type === 'agent_message')
        answer = typeof item.text === 'string' ? item.text : null;
      else if (type === 'turn.completed') completed = true;
      else if (type === 'turn.failed') failed = message_of(event);
      else if (type === 'error') add(`${message_of(event)}\n`);
    });
    child.stderr.setEncoding('utf8').on('data', add);
    child.stdin.on('error', () => {});
    child.stdin.end(text);
    const end = new Promise<End>((resolve) => {
      child.on('error', (error) => add(error.message));
      child.on('close', (code) => {
        begin(false);
        resolve({ task, answer, failed, completed, code, words: words.trim() });
      });
    });
    return { child, began, end };
  }
  /** Codex reads the name of the project from the folder. It holds no files, so nothing of the project runs here. */
  async function project_folder(): Promise<string> {
    const project = await repository();
    const path = join(folder, project ? 'project' : 'empty');
    mkdirSync(path, { recursive: true });
    if (!project) return path;
    for (const args of [
      ['init', '--quiet'],
      ['config', 'remote.origin.url', `https://github.com/${project}.git`],
    ]) {
      const { code, stderr } = await run('git', ['-C', path, ...args]);
      if (code) throw new Error(`Git could not make the folder of the project: ${stderr}`);
    }
    return path;
  }
  const no_message = ({ code, words }: End) => {
    if (code === null || /outcome (?:may be )?unknown/.test(words))
      return { state: 'unknown' } as const;
    if (code === 0) return { state: 'changed' } as const;
    return { state: 'refused', words } as const;
  };
  async function stop(): Promise<void> {
    if (!live) return;
    const { child, end } = live;
    child.kill('SIGINT');
    const late = new AbortController();
    void sleep(STOP_MS, undefined, { signal: late.signal }).then(
      () => child.kill('SIGKILL'),
      () => {},
    );
    await end;
    late.abort();
  }
  const cloud = ['--cloud', '--json', '--skip-git-repo-check'];
  return {
    label: 'Codex Cloud',
    rules:
      'A command can end with "Read-only file system". Then run it again and ask for approval to run it outside the sandbox. An automatic review answers at once. This is normal here. If you cannot ask, work in /dev/shm.',
    look_again_ms: () => 0,
    async start() {
      const choice = [
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
      ];
      const end = await open_turn([...cloud, ...choice], await project_folder(), HELLO).end;
      return end.task ? { state: 'started', task: end.task } : no_message(end);
    },
    async send(task, number, text) {
      // After a stop, the turn before can still listen.
      await stop();
      live = {
        ...open_turn(['resume', ...cloud, task], join(folder, 'empty'), text),
        number,
      };
      if (await live.began) return { state: 'sent' };
      const end = await live.end;
      if (/active turn/.test(end.words)) return { state: 'busy' };
      return no_message(end);
    },
    async read(_task, number) {
      if (live?.number !== number) return { state: 'lost' };
      const { answer, failed, completed } = await live.end;
      // A new prompt sends the message again, and does not find this end.
      if (!completed || answer === null) live = null;
      if (failed !== null) return { state: 'failed', words: failed };
      if (completed) return answer === null ? { state: 'changed' } : { state: 'ended', answer };
      return { state: 'lost' };
    },
    stop,
  };
}
