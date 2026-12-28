/** Runs the requests of a cloud Worker with the rights of its Ticket, each write one time. */
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { is_record } from '../../../core/records.ts';
import type { TaskRecord } from '../record/index.ts';
import { create_code } from './code.ts';
import { check_paths, put_file, read_text_file, RESULT_BYTES } from './files.ts';
import { split_command, type Request } from './read.ts';
import { check_command, OWN_COMMANDS, type Checked } from './table.ts';

export interface Ran {
  /** Null: it was ended before it was done, for example at its time limit. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
/** Starts a program with a list of words, never through a shell. */
export type RunProgram = (
  program: 'panels' | 'git' | 'gh',
  args: readonly string[],
  options?: { input?: string; environment?: Readonly<Record<string, string>> },
) => Promise<Ran>;
export interface RequestsOptions {
  readonly record: TaskRecord;
  readonly run: RunProgram;
  /** Tells the machine code that the answer of this write is saved here. */
  readonly forget_answer: (write_id: string) => Promise<void>;
  /** `artifacts/` of the Ticket. */
  readonly artifacts: string;
  readonly checkout: string;
  /** The private folder of the conversation. */
  readonly folder: string;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}
/** The exit codes of `panels` while the home did not confirm a write, and while nothing took the command. */
const UNCONFIRMED = 3;
const NOT_TAKEN = 2;
const ASK_AGAIN_MS = 5_000;
const is_answer = ({ code }: Ran) => code !== null && code !== UNCONFIRMED && code !== NOT_TAKEN;

/** The home and its machine code have no write with this ID. */
function never_arrived({ code, stdout }: Ran): boolean {
  if (code !== UNCONFIRMED) return false;
  const value: unknown = JSON.parse(stdout);
  return is_record(value) && value.publication === 'unknown';
}
/** All names and texts in a JSON value, one on each line. */
const texts_in = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(texts_in).join('\n')
    : is_record(value)
      ? Object.entries(value).flat().map(texts_in).join('\n')
      : String(value);

/** A write that can go out. */
interface Write {
  readonly args: readonly string[];
  readonly input: string;
}
/** A new Ticket as the home reads it, or what is wrong. */
function read_new_ticket(text: string): { input: string; texts: string } | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'Refused: the text is not correct JSON.';
  }
  if (!is_record(value)) return 'Refused: the text must be one JSON object.';
  const stages = is_record(value.workflow) ? value.workflow.stages : null;
  if (Array.isArray(stages) && stages.some((stage) => is_record(stage) && 'design' in stage))
    return 'Refused: a new Ticket from here cannot bring the design of a card.';
  return { input: JSON.stringify(value), texts: texts_in(value) };
}
/** Without the message of the error, which can name a folder of the home. */
const failed = (error: unknown): string =>
  `Refused: the home could not do this (${(error as NodeJS.ErrnoException).code ?? (error as Error).name}).`;

export function create_requests(options: RequestsOptions) {
  const { record, run, artifacts } = options;
  const code = create_code(options);
  const words_of = ({ stdout, stderr }: Ran) => `${stdout}\n${stderr}`.trim();

  async function own(name: string, { words, options: given }: Checked, text: string) {
    switch (name) {
      case 'file get': {
        const link = words[0]!;
        if (!link.startsWith('/files/')) return 'Refused: a link starts with /files/.';
        const got = await run('panels', ['file', 'get', link, '--json']);
        if (got.code) return words_of(got);
        const { path } = JSON.parse(got.stdout) as { path: string };
        return isAbsolute(path) ? read_text_file(path) : words_of(got);
      }
      case 'file put':
      case 'file add': {
        const number = name === 'file put' ? 1 : Number(words[1]);
        return put_file(
          { artifacts, parts: join(options.folder, 'parts') },
          words[0]!,
          number,
          text,
        );
      }
      case 'code take':
        return code.take(words[0]!);
      case 'code pull-request open':
        return code.open_pull_request(words[0]!, {
          base: given.get('--base'),
          title: given.get('--title'),
          body: text,
        });
      default:
        return code.merge_pull_request(words[0]!);
    }
  }
  /** The write, or what is wrong. Nothing goes out here. */
  async function prepare(
    { name, given, options: chosen }: Checked,
    text: string,
    stage: string,
  ): Promise<Write | string> {
    const read = name === 'ticket create' ? read_new_ticket(text) : { input: text, texts: text };
    if (typeof read === 'string') return read;
    const problem = await check_paths(read.texts, artifacts);
    if (problem) return `Refused: ${problem}`;
    const args = [...name.split(' '), ...given];
    if (name === 'ticket propose') {
      if ((chosen.get('--stage') ?? stage) !== stage)
        return `Refused: this message is about the Stage ${stage}.`;
      if (!chosen.has('--stage')) args.push('--stage', stage);
    }
    return { args, input: read.input };
  }
  /** Goes on until the home answers. With one ID, the home does it one time. */
  async function write(
    { args, input }: Write,
    { write_id, began, signal }: { write_id: string; began: boolean; signal: AbortSignal },
  ): Promise<string> {
    let ask = began;
    let ran: Ran | null = null;
    for (;;) {
      if (ask) {
        const kept = await run('panels', ['executor', 'retry', write_id, '--json']);
        if (is_answer(kept)) return words_of(kept);
        if (!never_arrived(kept)) {
          ran = null;
          await options.wait(ASK_AGAIN_MS, signal);
          continue;
        }
        // `panels` itself refused it, for example for a wrong option.
        if (ran?.code === NOT_TAKEN) return words_of(ran);
      }
      ran = await run('panels', args, { input, environment: { PANELS_WRITE_ID: write_id } });
      if (is_answer(ran)) return words_of(ran);
      ask = true;
      await options.wait(ASK_AGAIN_MS, signal);
    }
  }

  /**
   * The result as text for the Worker. A request with a saved result does not run again, and a
   * write has a result only after the home answered.
   */
  async function run_request(
    request: Request,
    place: number,
    stage: string,
    signal: AbortSignal,
  ): Promise<string> {
    const saved = record.facts.open?.requests[place];
    if (saved?.result !== undefined) return saved.result;
    const write_id = saved?.write_id ?? randomUUID();
    const save = (result?: string) =>
      record.save_open({
        requests: {
          ...record.facts.open!.requests,
          [place]: { write_id, ...(result === undefined ? {} : { result }) },
        },
      });
    if (!saved) save();
    const run_or_prepare = async (): Promise<Write | string> => {
      const line = split_command(request.command);
      const checked = typeof line === 'string' ? line : check_command(line, request.text);
      if (typeof checked === 'string') return `Refused: ${checked}`;
      const text = request.text ?? '';
      if (checked.command.write) return prepare(checked, text, stage);
      if (Object.hasOwn(OWN_COMMANDS, checked.name)) return own(checked.name, checked, text);
      return words_of(await run('panels', [...checked.name.split(' '), ...checked.given]));
    };
    const ready = await run_or_prepare().catch(failed);
    if (typeof ready === 'string') {
      save(ready);
      return ready;
    }
    const result = await write(ready, { write_id, began: saved !== undefined, signal });
    save(result);
    await options.forget_answer(write_id).catch(() => {});
    return result;
  }
  return { run_request };
}
export type Requests = ReturnType<typeof create_requests>;

/** All results of one message. What is over the limit does not go to the maker. */
export function results_text(
  number: number,
  results: readonly { request: Request; result: string }[],
): string {
  let left = RESULT_BYTES;
  return results
    .map(({ request, result }, index) => {
      const size = Buffer.byteLength(result);
      const shown =
        size <= left ? result : `The result has ${size} bytes. Ask for it alone, or for less.`;
      left -= Buffer.byteLength(shown);
      return `[${number}.${index + 1}] ${request.command}\n${shown}`;
    })
    .join('\n\n');
}
