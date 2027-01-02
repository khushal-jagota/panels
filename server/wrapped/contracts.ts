import type { PrivateName } from './logic/names.ts';
import type { No } from './logic/picks.ts';

/** One month of a home, as the numbers that its own records give. */
export type SceneKind =
  | 'hits'
  | 'crowd'
  | 'towers'
  | 'windows'
  | 'skyline'
  | 'clock'
  | 'shelf'
  | 'papers'
  | 'sign'
  | 'grid'
  | 'calendar'
  | 'stamp'
  | 'spotlight'
  | 'pile'
  | 'strangers'
  | 'shrug'
  | 'breath'
  | 'talk';
export interface Cast {
  name: string;
  character: string;
  eyes: string;
  colour: string;
}
export interface Fact {
  id: string;
  /** True as it stands. The writer can say no more than this. */
  says: string;
  /** The only numbers and names that a screen can show. */
  values: Record<string, string>;
  /** The number and its words on the last page. */
  tile: [string, string];
  scenes: SceneKind[];
  /** What the picture draws. The writer does not see it. */
  draws: Record<string, unknown>;
  cast?: Cast;
  /** What the person wrote about it, with the day. */
  heard?: string[];
  /** Values that are private names. The writer does not see them, and a shared picture says these words. */
  hidden?: Record<string, string>;
  /** The words that the User approved for it. The writer keeps them or beats them. */
  good_words?: string;
  /** Its quoted values are words of the person or of the staff. Otherwise they are titles of jobs, and a shared picture hides those. */
  quotes_talk?: boolean;
  /** It has a place on each page. */
  must?: boolean;
}
/** What a page calls itself and its staff. Another kind of page can use the same writer. */
export interface Setting {
  title(name: string): string;
  staff: string;
  scenes?: Partial<Record<SceneKind, string>>;
}
export interface MonthFacts {
  month: string;
  name: string;
  staff: Cast[];
  facts: Fact[];
  titles: string[];
  said: string[];
  /** Each text of the person and of a job that the page can show. The judge gets these. */
  to_judge: string[];
  /** A shared picture must not say these. */
  private_names: PrivateName[];
  /** The times that the person said no, for an agent that reads how each answer went. */
  answers_to_no: No[];
  /** The same number for the same person and month, so chance always picks the same character. */
  seed: number;
  /** A habit of the person brought it. Null with too few messages. */
  character: string | null;
  numbers: { label: string; value: string }[];
}

/** What the writer returns. Its numbers are names of values. */
export interface Line {
  size: 'title' | 'turn' | 'note';
  text: string;
}
export interface Screen {
  fact: string;
  scene: SceneKind;
  lines: Line[];
  /** For the five rows of `hits`. */
  remarks?: string[];
}
export interface Story {
  opening: string;
  screens: Screen[];
  type: { name: string; because: string[]; turn: string };
  ending: string;
}

/** A finished month, with every number filled in. The player in the web app draws it. */
export interface WrappedPage {
  month: string;
  name: string;
  staff: Cast[];
  /** Chance orders the staff and picks the guests from this, so an old page keeps its cast. */
  seed: number;
  /** The character of the person, who leads the staff. An older page has none. */
  character?: string;
  opening: string;
  ending: string;
  screens: (Screen & { draws: Record<string, unknown>; lead: Cast | null })[];
  type: Story['type'];
  tiles: [string, string][];
  /** The names of Managers and jobs. A text says `[[0]]` for the first one: the app shows it, and a shared picture says the other words. */
  names: [name: string, shared: string][];
}

export type WrappedProblem =
  'signed_out' | 'usage_limit' | 'no_agent' | 'little' | 'stopped' | 'failed';
export interface WrappedMonth {
  month: string;
  name: string;
  /** The kind of person that the page names. Null: nobody made this month yet. */
  type: string | null;
  /** About how many tokens the month needs. Null for a finished month, and without an agent. */
  tokens: number | null;
  /** The home still counts it. If there is too little to tell, the month goes after that. */
  counting: boolean;
}
export interface WrappedChoice {
  backend_key: string;
  account_id: string;
  model_id: string;
}
export interface WrappedView {
  settings?: { programs: string[]; choice: WrappedChoice | null };

  /** The agent that gets the words of the person. Null when it was not needed or not found. */
  agent: { key: string; label: string } | null;
  /** Why no agent can write now: the agents that can do it after a sign-in, and the ones that the home cannot read. */
  missing: { problem?: string; looking: boolean; agents: string[]; silent: string[] } | null;
  /** The month that ended, when it has enough to tell and nobody made it yet. */
  offer: WrappedMonth | null;
  /** The newest month first. */
  months: WrappedMonth[];
  running: { month: string; name: string; step: 'counting' | 'writing' } | null;
  failed: { month: string; name: string; problem: WrappedProblem; agent: string | null } | null;
}
