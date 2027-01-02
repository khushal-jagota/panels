/** The commands that a cloud Worker can ask for. What is not here does not run. */
import { NAME } from './files.ts';

export interface Command {
  /** Options of the command. True: a value follows. */
  readonly options?: Readonly<Record<string, boolean>>;
  /** How many words can follow the command. */
  readonly words?: readonly [least: number, most: number];
  readonly text?: 'needed';
  /** A write has an ID, so the home does it one time. */
  readonly write?: true;
  /** For the rules of the Worker. */
  readonly help: string;
}
const PAGE = { '--limit': true, '--offset': true };

export const STAFF_COMMANDS: Readonly<Record<string, Command>> = {
  'ticket show': {
    options: { '--decision': false },
    words: [0, 20],
    help: 'ticket show [TICKET_ID] [PART...]',
  },
  'ticket history': {
    options: { '--previous': false, '--limit': true, '--before': true, '--after': true },
    words: [0, 1],
    help: 'ticket history [TICKET_ID] [--limit N]',
  },
  'ticket list': {
    options: {
      ...PAGE,
      ...{ '--unblocked': false, '--manager': true, '--chief': false, '--needs': true },
      ...{ '--backlog': false, '--done': false, '--all': false, '--worker-type': true },
      ...{ '--stage': true, '--exclude-stage': true, '--search': true, '--project': true },
      ...{ '--project-id': true, '--machine-id': true },
    },
    help: 'ticket list [--search TEXT] [--manager ID]',
  },
  'manager list': {
    options: { ...PAGE, '--search': true, '--project': true, '--project-id': true },
    help: 'manager list [--search TEXT]',
  },
  'skill show': { words: [1, 1], help: 'skill show NAME' },
  'message status': { words: [1, 1], help: 'message status MESSAGE_ID' },
  recap: { text: 'needed', write: true, help: 'recap, with the recap as text' },
  'ticket propose': {
    options: { '--read-note': true, '--stage': true },
    text: 'needed',
    write: true,
    help: 'ticket propose, with the proposal as text',
  },
  'send-message': {
    options: {
      ...{ '--owner': false, '--chief': false, '--ticket': true, '--manager': true },
      ...{ '--urgent': false, '--file': true, '--mode': true },
    },
    text: 'needed',
    write: true,
    help: 'send-message --owner | --chief | --ticket ID | --manager ID [--file artifacts/NAME ...], with the message as text',
  },
  'ticket create': {
    options: { '--machine-id': true },
    text: 'needed',
    write: true,
    help: 'ticket create, with the JSON record as text',
  },
  'wait-for-checks': { words: [1, 1], write: true, help: 'wait-for-checks PULL_REQUEST_URL' },
};
/** Commands of this program. They are not part of `staff`. */
export const OWN_COMMANDS: Readonly<Record<string, Command>> = {
  'file upload': {
    words: [1, 1],
    help: 'file upload NAME (get instructions to send any local file to artifacts/NAME)',
  },
  'file received': { words: [1, 1], help: 'file received ID (remove the branch after a download)' },
  'file receive': { words: [2, 2], help: 'file receive ID COMMIT (finish an upload)' },
  'file get': {
    options: { '--download': false },
    words: [1, 1],
    help: 'file get /files/... [--download] (small text appears inline unless you ask for a download)',
  },
  'file put': {
    words: [1, 1],
    text: 'needed',
    help: 'file put NAME, with the content as text (saves a text file as artifacts/NAME)',
  },
  'file add': {
    words: [2, 2],
    text: 'needed',
    help: 'file add NAME N, with part N as text (2, 3, ... after file put)',
  },
  'code take': {
    words: [1, 1],
    help: 'code take BRANCH (brings a branch that you pushed to the checkout of the Ticket)',
  },
  'code pull-request open': {
    options: { '--base': true, '--title': true },
    words: [1, 1],
    text: 'needed',
    help: 'code pull-request open BRANCH --base BASE --title "TITLE", with the description as text',
  },
  'code pull-request merge': {
    options: { '--head': true },
    words: [1, 1],
    help: 'code pull-request merge NUMBER --head COMMIT (merges only this full commit)',
  },
};

export interface Checked {
  readonly name: string;
  readonly command: Command;
  readonly words: readonly string[];
  readonly options: ReadonlyMap<string, string>;
  /** The words after the name, as given. */
  readonly given: readonly string[];
}
/** The command, or one sentence about what is wrong. */
export function check_command(line: readonly string[], text: string | null): Checked | string {
  const all = { ...STAFF_COMMANDS, ...OWN_COMMANDS };
  const parts = line[0] === 'panels' || line[0] === 'staff' ? line.slice(1) : line;
  const length = [3, 2, 1].find((count) => Object.hasOwn(all, parts.slice(0, count).join(' ')));
  if (length === undefined) return 'This command is not available here.';
  const name = parts.slice(0, length).join(' ');
  const command = all[name]!;
  const given = parts.slice(length);
  const words: string[] = [];
  const options = new Map<string, string>();
  for (let at = 0; at < given.length; at += 1) {
    const word = given[at]!;
    if (!word.startsWith('-')) {
      words.push(word);
      continue;
    }
    const has_value = command.options?.[word];
    if (has_value === undefined) return `${name} has no option ${word} here.`;
    const value = has_value ? given[(at += 1)] : '';
    if (value === undefined || value.startsWith('-')) return `${word} needs a value.`;
    if (
      word === '--file' &&
      (!value.startsWith('artifacts/') || !NAME.test(value.slice('artifacts/'.length)))
    )
      return 'Use --file artifacts/NAME.';
    options.set(word, value);
  }
  const [least, most] = command.words ?? [0, 0];
  if (words.length < least || words.length > most) return `Write it as: ${command.help}.`;
  if (command.text === 'needed' && !text?.trim()) return `${name} needs a "text".`;
  if (!command.text && text !== null) return `${name} takes no "text".`;
  return { name, command, words, options, given };
}
