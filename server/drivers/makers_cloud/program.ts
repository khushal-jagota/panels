/**
 * The program that stands in the place of an agent for one conversation. It speaks ACP to the
 * machine code. Its arguments are the module of the maker, the
 * program of the maker, the private folder, the model and the effort.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request } from '../../executor/machine/ipc_client.ts';
import { WORKTREE_DIRECTORY } from '../../files/logic/ticket_folder.ts';
import { TurnFailed, type CreateMaker, type PersonQuestion } from './contracts.ts';
import { is_cancelled, is_yes, question_form } from './question.ts';
import { open_record } from './record/index.ts';
import { create_code } from './requests/code.ts';
import { create_requests, type RunProgram } from './requests/run.ts';
import { create_worker, type Chat } from './worker.ts';

const LEGACY_CLI = fileURLToPath(new URL('../../cli/main.ts', import.meta.url));
/** A write waits through an update of the home. */
const PROGRAM_TIMEOUT_MS = 10 * 60_000;
const PROGRAM_OUTPUT_BYTES = 16 * 1024 * 1024;
const SESSION_ERROR = -32002;

const [maker_module, executable, folder, model, effort] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
const { create_maker } = (await import(pathToFileURL(maker_module).href)) as {
  create_maker: CreateMaker;
};
const empty = join(folder, 'empty');
mkdirSync(empty, { recursive: true });

const run: RunProgram = (program, args, { input, environment, signal } = {}) =>
  new Promise((resolve) => {
    const [file, words] =
      program === 'panels' ? [process.execPath, [LEGACY_CLI, ...args]] : [program, args];
    const child = execFile(
      file,
      words,
      {
        cwd: empty,
        env: { ...process.env, ...environment },
        timeout: PROGRAM_TIMEOUT_MS,
        signal,
        maxBuffer: PROGRAM_OUTPUT_BYTES,
      },
      (error, stdout, stderr) =>
        resolve({
          code: error?.signal ? null : typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          stdout,
          stderr:
            stderr ||
            (error?.signal
              ? 'It was ended before it was done.'
              : error && typeof error.code !== 'number'
                ? error.message
                : ''),
        }),
    );
    child.stdin!.on('error', () => {});
    child.stdin!.end(input ?? '');
  });

const STOP_ARRIVES_MS = 5_000;
const questions = new Map<unknown, (result: unknown) => void>();
let session_id = '';
const ask_person = (question: PersonQuestion) =>
  new Promise<boolean>((resolve) => {
    const id = `question-${randomUUID()}`;
    questions.set(id, async (result) => {
      // The home cancels the question just before it sends the Stop.
      if (is_cancelled(result) && turn) await wait(STOP_ARRIVES_MS, turn.signal).catch(() => {});
      resolve(is_yes(result));
    });
    say({
      id,
      method: 'elicitation/create',
      params: { sessionId: session_id, ...question_form(question) },
    });
  });
const wait = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal });

// The home starts an agent in the folder of its Ticket.
const checkout = join(process.cwd(), WORKTREE_DIRECTORY);
const { repository } = create_code({ checkout, run });
const record = open_record(folder);
const worker = create_worker({
  maker: create_maker({
    ...{ executable, folder, run, ask_person, model, effort },
    repository,
  }),
  record,
  requests: create_requests({
    record,
    run,
    artifacts: process.env.PLAN_TICKET_ARTIFACTS_DIR!,
    checkout,
    folder,
    wait,
    ask_machine: (question, submission_id) => request(question, { submission_id }),
  }),
  async ticket(with_project) {
    const shown = await run('panels', ['ticket', 'show', '--json']);
    if (shown.code) throw new TurnFailed(`The home did not show the Ticket: ${shown.stderr}`);
    const { header } = JSON.parse(shown.stdout) as {
      header: { stage: string; starting_branch: string | null };
    };
    return { ...header, project: with_project ? await repository() : null };
  },
  new_name: () => randomUUID(),
  now_ms: Date.now,
  wait,
});

type Json = Record<string, unknown>;
const say = (message: Json) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
let turn: AbortController | null = null;

function chat_of(sessionId: string): Chat {
  const update = (value: Json) =>
    say({ method: 'session/update', params: { sessionId, update: value } });
  const content = (text: string) => ({ type: 'text', text });
  let gap = '';
  return {
    text(words) {
      update({ sessionUpdate: 'agent_message_chunk', content: content(`${gap}${words}`) });
      gap = '\n\n';
    },
    step(title) {
      const toolCallId = randomUUID();
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        title,
        kind: 'other',
        status: 'in_progress',
      });
      return (result) =>
        update({
          ...{ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' },
          ...(result ? { content: [{ type: 'content', content: content(result) }] } : {}),
        });
    },
  };
}
async function answer(method: string, params: Json): Promise<Json> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: false } },
        agentInfo: { name: 'makers-cloud', version: '1' },
      };
    case 'session/new':
      // One folder belongs to one conversation, so a new session never finds an earlier task.
      if (record.facts.task) throw new Error('This conversation has a task already.');
      return { sessionId: randomUUID() };
    case 'session/load':
      return {};
    case 'session/prompt': {
      const prompt = (params.prompt as { type: string; text?: string }[])
        .flatMap(({ type, text }) => (type === 'text' && text ? [text] : []))
        .join('\n\n');
      session_id = params.sessionId as string;
      turn = new AbortController();
      const { signal } = turn;
      try {
        await worker.turn(prompt, chat_of(session_id), signal);
        return { stopReason: 'end_turn' };
      } catch (error) {
        if (signal.aborted) return { stopReason: 'cancelled' };
        throw error;
      }
    }
    default:
      throw new Error(`This program does not know ${method}.`);
  }
}
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const {
      id,
      method,
      params = {},
      result,
    } = JSON.parse(line) as {
      id?: unknown;
      method?: string;
      params?: Json;
      result?: unknown;
    };
    if (method === undefined) {
      questions.get(id)?.(result);
      questions.delete(id);
      return;
    }
    if (method === 'session/cancel') {
      const stopped = worker.stop();
      turn?.abort();
      void stopped.catch((error: unknown) => console.error('The maker did not stop:', error));
      return;
    }
    if (id === undefined) return;
    void answer(method, params).then(
      (result) => say({ id, result }),
      (error: unknown) =>
        say({
          id,
          error: {
            code: SESSION_ERROR,
            message: error instanceof Error ? error.message : String(error),
          },
        }),
    );
  })
  .on('close', () => process.exit(0));
