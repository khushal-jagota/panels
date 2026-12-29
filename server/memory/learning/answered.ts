/**
 * Finds what a message of the User answers, and says it in words of Regular Staff. All that read the User's
 * words get this one text: who wrote which piece, the note, and the filing agent.
 */
import type { Answered, Line, Speaker } from './contracts.ts';
import { cut } from './json_question.ts';

/** The User mostly answers this text, so it gets the most room. */
const MAIN_TEXT = 2000;
const SENT_TEXT = 1000;
const OTHER_TEXT = 500;
const PROPOSAL_TEXT = 700;
const MAX_LINES = 3;
/** What a line is that asks the User. */
export const QUESTION = 'question';
export const NAMES: Readonly<Record<Speaker, string>> = {
  user: 'The User',
  boss: 'The Boss',
  manager: 'A Manager',
  worker: 'The Worker',
  another: 'Another agent',
  system: 'Regular Staff',
  unknown: 'Somebody, and nobody knows who',
};
const SEVERAL =
  'The User mostly answers what was written to them. Their own words show which text they mean, and they can also begin something new.';

function sentence(line: Line, limit: number): string {
  const { by, about, to_user, proposal_for, text } = line;
  if (proposal_for !== undefined && !text.trim())
    return `${NAMES[by]} filed a proposal for ${proposal_for}. The text of that proposal is not kept.`;
  const how =
    proposal_for !== undefined
      ? `filed this proposal for ${proposal_for}`
      : to_user
        ? about === QUESTION
          ? 'asked the User'
          : 'wrote to the User'
        : about
          ? `wrote this ${about}, not to the User`
          : 'wrote in this conversation';
  const changed = line.is_changed ? ' The Ticket has a changed text there now.' : '';
  return `${NAMES[by]} ${how}: "${cut(text, limit)}"${changed}`;
}
/** An agent often says only after a message what its link shows. */
export const written_after = (line: Line): string =>
  `An agent wrote this to the User after the message. It is no view of the User, also when it says what they want. ${sentence(line, SENT_TEXT)}`;
function answered(lines: readonly Line[]): Answered | null {
  const main =
    lines.findLast(({ to_user }) => to_user) ??
    lines.findLast(({ about }) => !about) ??
    lines.at(-1);
  if (!main) return null;
  const texts = lines.map((line) =>
    sentence(line, line === main ? MAIN_TEXT : line.to_user ? SENT_TEXT : OTHER_TEXT),
  );
  const many = lines.length > 1 ? ` ${SEVERAL}` : '';
  return {
    text: `The message comes after these words, which are not the User's.${many}\n${texts.join('\n')}`,
    words: lines.map(({ text }) => text).join('\n'),
    shown: main.text.trim() ? cut(main.text, PROPOSAL_TEXT) : null,
  };
}
/** Null is a text that was not kept. */
export const answered_proposal = (text: string | null): Answered => ({
  text:
    text === null
      ? 'It answers a proposal of the Worker. The text of that proposal is not kept.'
      : `It answers these words of the Worker, which are not the User's: "${cut(text, PROPOSAL_TEXT)}"`,
  words: text ?? '',
  shown: text === null ? null : cut(text, PROPOSAL_TEXT),
});
export const answered_question = (question: Line | undefined): Answered | null =>
  answered(question ? [question] : []);

/** Reads the lines of a talk in their order, and knows what the next message of the User answers. */
export class OpenWords {
  /** The stages whose proposal is decided. It stays what a message answers until an agent writes again. */
  readonly #settled = new Set<string>();
  /** What agents sent to the User since the last message of the User. */
  #sent: Line[] = [];
  /** What the agent of this conversation wrote and sent to nobody. Older lines go when it writes again. */
  #own: Line[] = [];
  #own_is_old = false;
  /** The line directly before the message. Null when that is a message of the User. */
  #last: Line | null = null;
  #before: Answered | null = null;

  /** A line of somebody else than the User. */
  heard(line: Line): void {
    if ((!line.text.trim() && line.proposal_for === undefined) || line.by === 'system') return;
    this.#sent = this.#sent.filter((one) => !this.#settled.has(one.proposal_for ?? ''));
    this.#settled.clear();
    this.#last = line;
    if (line.to_user) this.#sent.push(line);
    else if (!line.about) {
      this.#own = this.#own_is_old ? [line] : [...this.#own, line].slice(-MAX_LINES);
      this.#own_is_old = false;
    }
  }
  /** A question that has its answer waits for no message. */
  closed(question: Line): void {
    this.#sent = this.#sent.filter((line) => line !== question);
    if (this.#last === question) this.#last = this.#sent.at(-1) ?? this.#own.at(-1) ?? null;
  }
  settled(proposal_for: string): void {
    this.#settled.add(proposal_for);
  }
  /** The User wrote. A second message in a row answers the same as the first. */
  take(): Answered | null {
    if (this.#last) {
      const lines = this.#sent.length ? this.#sent.slice(-MAX_LINES) : [...this.#own];
      if (!lines.includes(this.#last)) lines.push(this.#last);
      this.#before = answered(lines);
    }
    this.#sent = [];
    this.#own_is_old = true;
    this.#last = null;
    return this.#before;
  }
}
