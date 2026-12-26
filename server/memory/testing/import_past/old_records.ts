/** Reads what the old records of one home say in another form. Only the import of that home needs it. */
import { is_record } from '../../../core/records.ts';

/** From this moment each message has its saved sender. */
export const SENDERS_ARE_SAVED = Date.UTC(2026, 8, 18) / 1000;
const OLD_REFUSAL = 'The user rejected your proposal and provided the following guidance:';

export interface Sender {
  readonly kind: 'owner' | 'chief' | 'manager' | 'ticket';
  readonly id: string;
}
/**
 * Who wrote a message without a saved sender. Only the chat page wrote the label "owner". The server
 * wrote it too on a refusal, whoever refused, so nobody knows who wrote such a text.
 */
export function old_sender(sender_label: string, text: string, at: number): Sender | null {
  if (at >= SENDERS_ARE_SAVED) return null;
  if (sender_label === 'owner')
    return text.trimStart().startsWith(OLD_REFUSAL) ? null : { kind: 'owner', id: 'owner' };
  if (sender_label === 'Chief') return { kind: 'chief', id: 'chief' };
  const ticket = /^Ticket (t_\w+)$/.exec(sender_label);
  if (ticket) return { kind: 'ticket', id: ticket[1]! };
  const manager = /^(?:sprint_item_supervisor_|Sprint Item )(si_\w+)$/.exec(sender_label);
  return manager ? { kind: 'manager', id: manager[1]! } : null;
}
/** `/compact` and its like are no words about the work. */
export const is_only_a_command = (text: string) => /^\s*\/[a-z][\w-]*\s*$/.test(text);

export interface Refusal {
  readonly by: Sender;
  readonly stage: string;
  readonly message: string;
}
const KINDS: Readonly<Record<string, Sender['kind']>> = {
  owner: 'owner',
  chief: 'chief',
  manager: 'manager',
  sprint_item: 'manager',
};
/** Before the reviews were saved, the next step of the Worker held the note with the name of its writer. */
export function refusals_in_step(text: string): Refusal[] {
  const [, block] =
    /\[Ticket revision feedback\]\n([\s\S]*?)\n?\[\/Ticket revision feedback\]/.exec(text) ?? [];
  if (block === undefined) return [];
  const heading = /^Revision feedback from (\w+) (\S+) for stage (\w+):[ \t]*\n?/gm;
  const found = [...block.matchAll(heading)];
  return found.flatMap(({ index, 0: all, 1: kind, 2: id, 3: stage }, at) => {
    const message = block.slice(index + all.length, found[at + 1]?.index).trim();
    const known = KINDS[kind!];
    return known && message ? [{ by: { kind: known, id: id! }, stage: stage!, message }] : [];
  });
}

/** A step that filed a proposal. The text is null when the step does not show it. */
export interface Filing {
  readonly at: number;
  readonly stage: string | null;
  readonly text: string | null;
  /** When the Worker was at work again. A later filing can be hidden in that work. */
  readonly at_work_again: number;
}
/** The file with the proposals of each Ticket, next to the database of the copy. */
export const FILED_PROPOSALS = 'filed-proposals.json';
export type FiledProposals = Record<string, { at: number; text: string | null }[]>;
export interface Step {
  readonly at: number;
  readonly title: string;
  readonly detail: string | null;
  readonly failed: boolean;
}
const FILES_A_PROPOSAL = /\bpanels (?:worker|ticket|my-ticket|worker my-ticket) propose\b/g;
const HERE_TEXT = /<<(-?)\s*\\?(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=\s|$|\)|['"])/g;
const file_name = (path: string) => path.split('/').at(-1)!;
function command_of({ title, detail }: Step): {
  command: string;
  written: [string, string | null] | null;
} {
  let given: unknown = null;
  try {
    given = detail === null ? null : JSON.parse(detail);
  } catch {
    return { command: detail!, written: null };
  }
  if (!is_record(given)) return { command: title, written: null };
  const command = given.command ?? given.cmd;
  const { file_path, content } = given;
  return {
    command: Array.isArray(command)
      ? command.join(' ')
      : typeof command === 'string'
        ? command
        : '',
    written:
      typeof file_path === 'string'
        ? [file_name(file_path), typeof content === 'string' ? content : null]
        : null,
  };
}
/** A shell changes these parts, so the step does not show the text that was filed. */
const is_exact = (text: string, quote: string) => quote !== '' || !/[$`\\]/.test(text);

const line_with = (command: string, at: number) =>
  command.slice(command.lastIndexOf('\n', at) + 1, at);

/** A Worker files the text that it just wrote, and then it stops. */
const FEW_STEPS = 3;

/** Each proposal that a Worker filed, oldest first. */
export function filings_in(steps: readonly Step[]): Filing[] {
  const files = new Map<string, string | null>();
  const written_in = new Map<string, number>();
  const filings: Filing[] = [];
  const fresh_text = (name: string, number: number) =>
    number - (written_in.get(name) ?? -Infinity) > FEW_STEPS ? null : (files.get(name) ?? null);
  for (const [number, step] of steps.entries()) {
    const { command, written } = command_of(step);
    if (written && !step.failed) {
      files.set(...written);
      written_in.set(written[0], number);
    }
    const here = [...command.matchAll(HERE_TEXT)];
    // A command inside a text is a quotation of it.
    const outside = (at: number) =>
      !here.some(({ index, 0: all }) => at > index + all.indexOf('\n') && at < index + all.length);
    const propose = [...command.matchAll(FILES_A_PROPOSAL)].filter(({ index }) => outside(index));
    for (const { index, 2: quote, 4: rest, 5: text } of here) {
      const line = command.slice(command.lastIndexOf('\n', index) + 1, index) + rest!;
      const target = /(>>?)\s*["']?([^\s"'<>|;&]+)/.exec(line);
      if (target) {
        const name = file_name(target[2]!);
        files.set(name, target[1] === '>' && is_exact(text!, quote!) ? text! : null);
        written_in.set(name, number);
      }
    }
    const changed = /(?:sed -i|perl -pi?|python3? |tee )[^\n]*?([\w.-]+\.(?:md|txt))/g;
    for (const [, name] of command.matchAll(changed)) files.set(name!, null);
    if (/\b(?:python3?|node|perl|sed|awk|tee|mv|cp|apply_patch)\b/.test(command))
      for (const name of files.keys()) if (command.includes(name)) files.set(name, null);
    // A file put together from parts, or by a program, is not in one here-text.
    for (const { index, 1: path } of command.matchAll(/>\s*["']?([^\s"'<>|;&()]+\.(?:md|txt))/g)) {
      const line = command.slice(command.lastIndexOf('\n', index) + 1).split('\n')[0]!;
      if (outside(index) && !line.includes('<<')) files.set(file_name(path!), null);
    }
    for (const { index } of propose) {
      const until = command.indexOf('\n', index);
      const line = command.slice(index, until < 0 ? undefined : until);
      if (/--help\b/.test(line)) continue;
      const own = line.split(/&&|;|\|\|/)[0]!;
      const direct = here.find((one) => one.index > index && one.index < index + own.length);
      const piped = here.find(
        (one) => one.index < index && !command.slice(one.index, index).includes('\n'),
      );
      const here_text = direct ?? piped;
      const file = /(?:<|--body-file[ =]|--file[ =])\s*["']?([^\s"'&|;<]+)/.exec(own);
      const by_a_program =
        here_text && !/\bcat\b|\bpanels\b/.test(line_with(command, here_text.index));
      // A step can file the proposal and then fail at a later command.
      const text =
        step.failed || by_a_program
          ? null
          : here_text
            ? is_exact(here_text[5]!, here_text[2]!)
              ? here_text[5]!
              : null
            : file
              ? fresh_text(file_name(file[1]!), number)
              : null;
      const stage = /--stage[ =]+["']?(\w+)/.exec(own)?.[1] ?? null;
      filings.push({
        at: step.at,
        stage,
        text: text?.trim() || null,
        at_work_again: steps[number + FEW_STEPS + 1]?.at ?? Infinity,
      });
    }
  }
  return filings;
}
/** The text that a decision was about: the last filing before it, if a step shows all of it. */
export function decided_text(
  filings: readonly Filing[],
  decision: { readonly field: string; readonly after: number; readonly at: number },
): string | null {
  const last = filings.findLast(({ at }) => at <= decision.at);
  if (!last || last.at <= decision.after || last.at_work_again < decision.at) return null;
  const stage = last.stage?.replace(/^needs_/, '');
  return stage === undefined || stage === decision.field ? last.text : null;
}
