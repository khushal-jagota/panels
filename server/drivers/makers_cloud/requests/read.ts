/** The requests in an answer of a cloud Worker. Nothing runs here. */
import { is_record } from '../../../core/records.ts';

export interface Request {
  readonly command: string;
  readonly text: string | null;
}
/** What came of a request. Only words: nothing changed. */
export type Outcome = string | { readonly did: string };
export type Requests =
  | { readonly state: 'none' }
  | { readonly state: 'wrong'; readonly words: string }
  | { readonly state: 'requests'; readonly requests: readonly Request[]; readonly rest: string };

const START = /^```(?:staff|panels)[ \t]*$/gm;

export function read_requests(answer: string, number: number): Requests {
  const last = [...answer.replaceAll('\r\n', '\n').matchAll(START)].at(-1);
  if (!last) return { state: 'none' };
  const wrong = (words: string): Requests => ({ state: 'wrong', words });
  const [block, after, ...more] = last.input
    .slice(last.index + last[0].length + 1)
    .split(/^```[ \t]*$/m);
  if (after === undefined || more.length || after.trim())
    return wrong('The block with the requests must be closed and must be the last thing in it.');
  let value: unknown;
  try {
    value = JSON.parse(block!);
  } catch {
    return wrong('The block with the requests is not correct JSON.');
  }
  if (!is_record(value) || !Array.isArray(value.calls) || !value.calls.length)
    return wrong('The block needs "reply_to" and a list "calls".');
  if (value.reply_to !== number)
    return wrong(`"reply_to" must be ${number}, the number of the message that you answer.`);
  const requests: Request[] = [];
  for (const call of value.calls) {
    if (
      !is_record(call) ||
      typeof call.command !== 'string' ||
      !(call.text === undefined || typeof call.text === 'string') ||
      Object.keys(call).some((key) => key !== 'command' && key !== 'text')
    )
      return wrong('Each call has a "command", and a "text" if the command needs one.');
    requests.push({ command: call.command, text: call.text ?? null });
  }
  return { state: 'requests', requests, rest: last.input.slice(0, last.index).trim() };
}

/** A longer one can be too long for the system. */
const COMMAND_CHARACTERS = 8_000;

/** The words of a command line, or what is wrong. No shell reads it, so only quotes have a meaning. */
export function split_command(line: string): string[] | string {
  if (line.length > COMMAND_CHARACTERS)
    return `A command has at most ${COMMAND_CHARACTERS} characters.`;
  if (/\p{Cc}/u.test(line.trim())) return 'A command is one line of plain text.';
  const words: string[] = [];
  const word = /\s*((?:"[^"]*"|'[^']*'|[^\s"'])+)/y;
  while (line.slice(word.lastIndex).trim()) {
    const found = word.exec(line);
    if (!found) return 'A quote is not closed.';
    words.push(found[1]!.replace(/"([^"]*)"|'([^']*)'/g, (_, a?: string, b?: string) => a ?? b!));
  }
  return words;
}
