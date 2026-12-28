/** What our program needs from the cloud of one maker. All `words` are full sentences for the chat. */
import type { RunProgram } from './requests/run.ts';

export type Start =
  | { readonly state: 'started'; readonly task: string }
  | { readonly state: 'refused'; readonly words: string }
  /** The maker can have made a task, and we do not know its ID. */
  | { readonly state: 'unknown' }
  | { readonly state: 'changed' }
  /** Nothing went out. The same start can go later. The chat shows the words one time. */
  | { readonly state: 'waits'; readonly words?: string };
export type Sent =
  | { readonly state: 'sent' }
  | { readonly state: 'refused'; readonly words: string }
  /** The task still works on an earlier message. */
  | { readonly state: 'busy' }
  | { readonly state: 'unknown' }
  | { readonly state: 'gone' }
  | { readonly state: 'changed' };
export type Read =
  | { readonly state: 'working' }
  | { readonly state: 'ended'; readonly answer: string }
  /** The answer went by while nobody listened. The task gives it again when it is asked. */
  | { readonly state: 'lost' }
  | { readonly state: 'failed'; readonly words: string }
  | { readonly state: 'gone' }
  /** The maker answered in a form that we do not know. */
  | { readonly state: 'changed' };

export interface Maker {
  /** Such as `Claude's cloud`. */
  readonly label: string;
  /** What a Worker must know only in this cloud. */
  readonly rules?: string;
  /** Starts one task that does no work yet. Each call that works makes a new task. */
  start(name: string): Promise<Start>;
  /** The task of a start with an unknown end, or null while nothing shows it. Absent: no way to look. */
  find?(name: string): Promise<string | null>;
  /** The same number again does no work twice. */
  send(task: string, number: number, text: string): Promise<Sent>;
  /** The answer to exactly this message. */
  read(task: string, number: number): Promise<Read>;
  /** How long to wait before the next look, by the time since the message went out. */
  look_again_ms(since_ms: number): number;
  /** Asks one time for an answer that is very late. The chat shows the words that come back. */
  remind?(task: string, number: number): Promise<string>;
  /** Asks the maker to stop the turn. Some makers have no such way. */
  stop(task: string): Promise<void>;
}
/** Goes to the home one time. `no_answer`: the home can have done it. */
export type AskHome = (
  path: string,
  body: Readonly<Record<string, string | null>>,
) => Promise<
  | { readonly state: 'answered'; readonly value: unknown }
  | { readonly state: 'refused'; readonly words: string }
  | { readonly state: 'not_sent' }
  | { readonly state: 'no_answer' }
>;
/** The identity of the Ticket is only for `panels`, and not for the program of a maker. */
export const maker_environment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PLAN_')));
export interface MakerOptions {
  /** The unchanged program of the maker, with the sign-in that the person made. */
  readonly executable: string;
  /** The private folder of the conversation. */
  readonly folder: string;
  readonly run: RunProgram;
  readonly ask_home: AskHome;
  /** The project of the Ticket on GitHub as `owner/name`. */
  readonly repository: () => Promise<string | null>;
  readonly model: string;
  /** Empty: the default of the model. */
  readonly effort: string;
}
/** The module of a maker has this function with the name `create_maker`. */
export type CreateMaker = (options: MakerOptions) => Maker;
/** The turn fails with these words in the chat. */
export class TurnFailed extends Error {}
