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
  readonly code: number;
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
}
/** The home and its machine code have no write with this ID. */
const never_arrived = ({ stdout }: Ran): boolean => {
  const value: unknown = JSON.parse(stdout);
  return is_record(value) && value.publication === 'unknown';
};
/** The exit code of `panels` while the home did not confirm a write. */
const UNCONFIRMED = 3;
const UNCONFIRMED_TRIES = 3;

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
  async function panels(
    name: string,
    checked: Checked,
    text: string,
    { write_id, repeats, stage }: { write_id: string; repeats: boolean; stage: string },
  ) {
    const { command, given } = checked;
    const args = [...name.split(' '), ...given];
    if (!command.write) return words_of(await run('panels', args));
    const problem = await check_paths(text, artifacts);
    if (problem) return `Refused: ${problem}`;
    if (name === 'ticket create' && /"design"\s*:/.test(text))
      return 'Refused: a new Ticket from here cannot bring the design of a card.';
    if (name === 'ticket propose') {
      if ((checked.options.get('--stage') ?? stage) !== stage)
        return `Refused: this message is about the Stage ${stage}.`;
      if (!checked.options.has('--stage')) args.push('--stage', stage);
    }
    const kept_answer = () => run('panels', ['executor', 'retry', write_id, '--json']);
    let ran = repeats ? await kept_answer() : null;
    if (!ran || (ran.code === UNCONFIRMED && never_arrived(ran)))
      ran = await run('panels', args, {
        input: text,
        environment: { PANELS_WRITE_ID: write_id },
      });
    for (let tries = 1; ran.code === UNCONFIRMED && tries < UNCONFIRMED_TRIES; tries += 1)
      ran = await kept_answer();
    if (ran.code !== UNCONFIRMED) return words_of(ran);
    const look = command.look?.({ text, write_id });
    return [
      'It is not known if this command ran. It does not run again by itself.',
      ...(look ? [`This is the state now:\n${words_of(await run('panels', look))}`] : []),
    ].join('\n');
  }

  /** The result as text for the Worker. A request with a saved result does not run again. */
  async function run_request(request: Request, place: number, stage: string): Promise<string> {
    const saved = record.facts.open?.requests[place];
    if (saved?.result !== undefined) return saved.result;
    const line = split_command(request.command);
    const checked = line ? check_command(line, request.text) : 'A quote is not closed.';
    const write_id = saved?.write_id ?? randomUUID();
    const save = (result?: string) =>
      record.save_open({
        requests: {
          ...record.facts.open!.requests,
          [place]: { write_id, ...(result === undefined ? {} : { result }) },
        },
      });
    if (!saved) save();
    let result: string;
    if (typeof checked === 'string') result = `Refused: ${checked}`;
    else {
      const text = request.text ?? '';
      const { name } = checked;
      result = Object.hasOwn(OWN_COMMANDS, name)
        ? await own(name, checked, text)
        : await panels(name, checked, text, { write_id, repeats: saved !== undefined, stage });
      if (checked.command.write) {
        save(result);
        await options.forget_answer(write_id).catch(() => {});
        return result;
      }
    }
    save(result);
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
