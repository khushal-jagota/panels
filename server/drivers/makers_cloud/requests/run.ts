/** Runs the requests of a cloud Worker with the rights of its Ticket, each write one time. */
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { is_record } from '../../../core/records.ts';
import type { IpcResponse } from '../../../executor/wire.generated.ts';
import { NEW_TURN, type SavedRequest, type TaskRecord } from '../record/index.ts';
import { transfers } from './transfer.ts';
import { create_code } from './code.ts';
import { check_paths, put_file, read_text_file, RESULT_BYTES } from './files.ts';
import { split_command, type Outcome, type Request } from './read.ts';
import { check_command, OWN_COMMANDS, type Checked } from './table.ts';

export interface Ran {
  /** Null: it was ended before it was done, for example at its time limit. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
/** Starts a program with a list of words, never through a shell. */
export type RunProgram = (
  program: 'staff' | 'git' | 'gh',
  args: readonly string[],
  options?: {
    input?: string;
    environment?: Readonly<Record<string, string>>;
    /** Ends the program. */
    signal?: AbortSignal;
  },
) => Promise<Ran>;
export interface RequestsOptions {
  readonly transfer_prefix?: string;
  readonly record: TaskRecord;
  readonly run: RunProgram;
  /** The end of a write that the machine code kept, or that its answer is saved here. */
  readonly ask_machine: (
    question: 'retry' | 'forget_answer',
    write_id: string,
  ) => Promise<IpcResponse>;
  /** `artifacts/` of the Ticket. */
  readonly artifacts: string;
  readonly checkout: string;
  /** The private folder of the conversation. */
  readonly folder: string;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}
/** The exit code of `staff` while the home did not confirm a write. */
const UNCONFIRMED = 3;
const ASK_AGAIN_MS = 5_000;
const NOT_KNOWN = 'It is not known if this ran. Look at the state before you ask for it again.';
const DID_NOT_RUN = 'This did not run.';

type Kept =
  | { readonly state: 'ended'; readonly refused: boolean; readonly words: string }
  /** The home and its machine code have no write with this ID. */
  | { readonly state: 'never_arrived' }
  | { readonly state: 'waits' };
/** What the machine code knows of a write. Null: it did not answer. */
function read_kept(response: IpcResponse | null): Kept {
  const { receipt, result, error, unconfirmed } = response ?? {};
  if (receipt === 'uncertain') return { state: 'ended', refused: false, words: NOT_KNOWN };
  if (receipt)
    return {
      state: 'ended',
      refused: receipt === 'refused',
      words: typeof error?.message === 'string' ? error.message : JSON.stringify(error ?? result),
    };
  return { state: unconfirmed?.publication === 'unknown' ? 'never_arrived' : 'waits' };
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
const STAGE_ENDED = 'This did not run. The Stage ended.';
class Skipped extends Error {}
/** Without the message of the error, which can name a folder of the home. */
const failed = (error: unknown): string =>
  error instanceof Skipped
    ? error.message
    : `Refused: the home could not do this (${(error as NodeJS.ErrnoException).code ?? (error as Error).name}).`;

export function create_requests(options: RequestsOptions) {
  const { record, run, artifacts } = options;
  const code = create_code(options);
  const files = transfers(options);
  const words_of = ({ stdout, stderr }: Ran) => `${stdout}\n${stderr}`.trim();

  async function own(
    name: string,
    { words, options: given }: Checked,
    id: string,
    text: string,
    before_change: () => Promise<void>,
  ): Promise<Outcome> {
    switch (name) {
      case 'file upload':
        return files.upload(words[0]!, id, before_change);
      case 'file received':
        return files.received(words[0]!, before_change);
      case 'file receive':
        return files.receive(words[0]!, words[1]!, before_change);
      case 'file get': {
        const link = words[0]!;
        if (!link.startsWith('/files/')) return 'Refused: a link starts with /files/.';
        const got = await run('staff', ['file', 'get', link, '--json']);
        if (got.code !== 0) return words_of(got);
        const { path } = JSON.parse(got.stdout) as { path: string };
        if (!isAbsolute(path)) return words_of(got);
        const inline = given.has('--download') ? null : await read_text_file(path);
        return inline ?? files.download(path, id, before_change);
      }
      case 'file put':
      case 'file add': {
        const number = name === 'file put' ? 1 : Number(words[1]);
        return put_file(
          { artifacts, parts: join(options.folder, 'parts') },
          words[0]!,
          number,
          text,
          before_change,
        );
      }
      case 'code take':
        return code.take(words[0]!, before_change);
      case 'code pull-request open':
        return code.open_pull_request(
          words[0]!,
          {
            base: given.get('--base'),
            title: given.get('--title'),
            body: text,
          },
          before_change,
        );
      default:
        return code.merge_pull_request(words[0]!, given.get('--head'), before_change);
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
    if (name === 'send-message') {
      for (const [index, arg] of args.entries())
        if (arg === '--file')
          args[index + 1] = join(artifacts, args[index + 1]!.slice('artifacts/'.length));
    }
    if (name === 'ticket propose') {
      if ((chosen.get('--stage') ?? stage) !== stage)
        return `Refused: this message is about the Stage ${stage}.`;
      if (!chosen.has('--stage')) args.push('--stage', stage);
    }
    return { args, input: read.input };
  }
  async function ask_kept(write_id: string): Promise<Kept> {
    const ask = async () =>
      read_kept(await options.ask_machine('retry', write_id).catch(() => null));
    const kept = await ask();
    // A connection that breaks looks the same, but only one time.
    return kept.state === 'never_arrived' ? ask() : kept;
  }
  /** Goes on until the write ended. With one ID, the home does it one time. */
  async function write(
    prepared: () => Promise<Write | string>,
    before_change: () => Promise<void>,
    { write_id, began, signal }: { write_id: string; began: boolean; signal: AbortSignal },
  ): Promise<Outcome> {
    let ran: Ran | null = null;
    for (let ask = began; ; ask = true) {
      if (ask) {
        const kept = await ask_kept(write_id);
        const told = ran && ran.code !== null && ran.code !== UNCONFIRMED ? words_of(ran) : null;
        if (kept.state === 'ended')
          return kept.refused ? (told ?? kept.words) : { did: kept.words };
        if (kept.state === 'waits') {
          ran = null;
          await options.wait(ASK_AGAIN_MS, signal);
          continue;
        }
        // `staff` itself refused it, for example for a wrong option.
        if (told !== null) return told;
      }
      const ready = await prepared();
      if (typeof ready === 'string') return ready;
      const { args, input } = ready;
      const environment = { REGULAR_STAFF_WRITE_ID: write_id };
      try {
        await before_change();
      } catch (error) {
        if (error instanceof Skipped) return error.message;
        throw error;
      }
      ran = await run('staff', args, { input, environment, signal });
      if (ran.code === 0) return { did: words_of(ran) };
      signal.throwIfAborted();
      if (ran.code === null || ran.code === UNCONFIRMED) await options.wait(ASK_AGAIN_MS, signal);
    }
  }
  const check = ({ command, text }: Request) => {
    const line = split_command(command);
    return typeof line === 'string' ? line : check_command(line, text);
  };
  const save = (place: number, request: SavedRequest) =>
    record.save_open({ requests: { ...record.facts.open!.requests, [place]: request } });
  /** The result, and that this turn changed something, in one step. */
  const save_end = (
    place: number,
    write_id: string,
    outcome: Outcome,
    command?: string,
  ): string => {
    const done = typeof outcome !== 'string';
    const result = done ? outcome.did : outcome;
    const { open, turn = NEW_TURN } = record.facts;
    record.save({
      ...(done ? { turn: { ...turn, changed: true } } : {}),
      open: {
        ...open!,
        ...(done && result !== NOT_KNOWN && command === 'ticket propose'
          ? { recap_due: true }
          : {}),
        ...(done && command === 'recap' ? { recap_due: false } : {}),
        requests: { ...open!.requests, [place]: { write_id, result } },
      },
    });
    return result;
  };
  const forget = (write_id: string) =>
    options.ask_machine('forget_answer', write_id).catch(() => null);

  /**
   * The result as text for the Worker. A request with a saved result does not run again, and a
   * write has a result only after it ended.
   */
  async function run_request(
    request: Request,
    place: number,
    current_stage: () => Promise<string>,
    signal: AbortSignal,
  ): Promise<string> {
    const saved = record.facts.open?.requests[place];
    if (saved?.result !== undefined) return saved.result;
    const write_id = saved?.write_id ?? randomUUID();
    if (!saved) save(place, { write_id });
    const text = request.text ?? '';
    const checked = check(request);
    const { stage, recap_due } = record.facts.open!;
    const before_change = async () => {
      if (signal.aborted) throw new Skipped(DID_NOT_RUN);
      if (recap_due && typeof checked !== 'string' && checked.name === 'recap') return;
      const ended = record.facts.open!.stage_ended || (await current_stage()) !== stage;
      if (signal.aborted) throw new Skipped(DID_NOT_RUN);
      if (ended) {
        record.save_open({ stage_ended: true });
        throw new Skipped(STAGE_ENDED);
      }
    };
    let outcome: Outcome;
    if (typeof checked === 'string') outcome = `Refused: ${checked}`;
    else if (checked.command.write) {
      const prepared = () => prepare(checked, text, stage).catch(failed);
      outcome = await write(prepared, before_change, {
        write_id,
        began: saved !== undefined,
        signal,
      });
      const result = save_end(place, write_id, outcome, checked.name);
      await forget(write_id);
      return result;
    } else if (Object.hasOwn(OWN_COMMANDS, checked.name))
      outcome = await own(checked.name, checked, write_id, text, before_change).catch(failed);
    else {
      const ran = await run('staff', [...checked.name.split(' '), ...checked.given], { signal });
      if (ran.code !== 0) signal.throwIfAborted();
      outcome = words_of(ran);
    }
    return save_end(place, write_id, outcome);
  }
  /** The end of a request that does not run any more, as text for the Worker. */
  async function end_of(request: Request, place: number, resume?: AbortSignal): Promise<string> {
    const saved = record.facts.open!.requests[place];
    if (resume && record.facts.open!.recap_due) {
      const checked = check(request);
      if (typeof checked !== 'string' && checked.name === 'recap' && saved?.result === undefined)
        return run_request(request, place, async () => record.facts.open!.stage, resume);
    }
    if (!saved) return DID_NOT_RUN;
    let { result } = saved;
    if (result === undefined) {
      const checked = check(request);
      if (typeof checked === 'string' || !checked.command.write) return NOT_KNOWN;
      const kept = await ask_kept(saved.write_id);
      if (kept.state === 'waits') return NOT_KNOWN;
      if (kept.state === 'never_arrived') return DID_NOT_RUN;
      result = kept.words;
      if (resume)
        save_end(place, saved.write_id, kept.refused ? result : { did: result }, checked.name);
      else save(place, { ...saved, result });
      await forget(saved.write_id);
    }
    return result === NOT_KNOWN || result === DID_NOT_RUN || result === STAGE_ENDED
      ? result
      : `This is done. Its result:\n${result}`;
  }
  return { run_request, end_of };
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
        size <= left || result === STAGE_ENDED || result === DID_NOT_RUN || result === NOT_KNOWN
          ? result
          : `The result has ${size} bytes. Ask for it alone, or for less.`;
      left -= Buffer.byteLength(shown);
      return `[${number}.${index + 1}] ${request.command}\n${shown}`;
    })
    .join('\n\n');
}
