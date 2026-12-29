/** What our program needs from the cloud of one maker. All `words` are full sentences for the chat. */
import type { RunProgram } from './requests/run.ts';

export type Start =
  | { readonly state: 'started'; readonly task: string }
  | { readonly state: 'refused'; readonly words: string }
  /** The maker can have made a task, and we do not know its ID. */
  | { readonly state: 'unknown' }
  | { readonly state: 'changed' };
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

export type Reminded =
  | { readonly state: 'reminded'; readonly words: string }
  | { readonly state: 'refused'; readonly words: string }
  | { readonly state: 'gone' }
  | { readonly state: 'changed' };

export interface Maker {
  /** Such as `Claude's cloud`. */
  readonly label: string;
  /** What a Worker must know only in this cloud. */
  readonly rules?: string;
  /** Looks at what a start needs, before anything goes out. Gives the reason for no start, or null. */
  cannot_start?(): Promise<string | null>;
  /** Starts one task that does no work yet. Each call that works makes a new task. */
  start(name: string): Promise<Start>;
  /** The same number again does no work twice. */
  send(task: string, number: number, text: string): Promise<Sent>;
  /** The answer to exactly this message. */
  read(task: string, number: number): Promise<Read>;
  /** How long to wait before the next look, by the time since the message went out. */
  look_again_ms(since_ms: number): number;
  /** Asks for an answer that is very late. The chat shows the words that come back. */
  remind?(task: string, number: number): Promise<Reminded>;
  /** Asks the maker to stop the turn. Some makers have no such way. */
  stop(task: string): Promise<void>;
}
/** A yes or a no that only a person can give. */
export interface PersonQuestion {
  readonly title: string;
  readonly question: string;
  readonly yes: string;
  /** What a yes allows, under its button. */
  readonly yes_means: string;
  readonly no: string;
}
/** The identity of the Ticket is only for `panels`, and not for the program of a maker. */
export const maker_environment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PLAN_')));
export interface MakerOptions {
  /** The unchanged program of the maker, with the sign-in that the person made. */
  readonly executable: string;
  /** The private folder of the conversation. */
  readonly folder: string;
  readonly run: RunProgram;
  /** Waits for the person in the chat. Without an answer, for example after a Stop, it is a no. */
  readonly ask_person: (question: PersonQuestion) => Promise<boolean>;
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
