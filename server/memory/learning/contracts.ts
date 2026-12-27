/** Who wrote a line, by the sender that Panels saved. An old answer has no sender. */
export type Speaker = 'user' | 'boss' | 'manager' | 'worker' | 'another' | 'system' | 'unknown';

/** One line of the original. Tool steps are never in it. */
export interface Line {
  readonly at: number;
  readonly by: Speaker;
  readonly text: string;
  /** What the line is, when it is not a plain message. */
  readonly about?: string;
  readonly stage_id?: string;
  /** An agent sent it to the User, or asked them. */
  readonly to_user?: true;
  /** The label of the stage that this proposal is for. The text is empty when it was not kept. */
  readonly proposal_for?: string;
  /** The Ticket has another text for this proposal now, and nobody knows since when. */
  readonly is_changed?: true;
}
/** What a message of the User answers. None of it is the User's words. */
export interface Answered {
  /** In words of Panels, with who wrote each text and to whom. */
  readonly text: string;
  /** The whole texts, to find words that the User quotes back. */
  readonly words: string;
  /** The one text that a person sees. Null is a text that was not kept. */
  readonly shown: string | null;
}
/** Exact words of the User. */
export interface Said {
  readonly at: number;
  readonly text: string;
  readonly about: string;
  readonly answers: Answered | null;
  /** The first text that an agent wrote to the User after it. */
  readonly next: Line | null;
  readonly stage: WorkStage | null;
  /** The model that did the work. */
  readonly model: string | null;
}
export interface WorkStage {
  readonly id: string;
  readonly label: string;
  /** Null when the stage belongs to this one Ticket and to no Worker type. */
  readonly version: number | null;
  readonly guidance: string;
  readonly questions: readonly string[];
}
export interface WorkProposal {
  readonly field: string;
  readonly label: string;
  readonly text: string;
}
/** A finished Ticket, or one day of a Manager or The Boss, before a model reads it. */
export interface Work {
  readonly subject: 'ticket' | 'day';
  readonly id: string;
  readonly title: string;
  /** The day of the words, not of the filing. */
  readonly date: string;
  readonly worker_type: string | null;
  readonly brief: { readonly text: string; readonly by: string } | null;
  readonly stages: readonly WorkStage[];
  readonly proposals: readonly WorkProposal[];
  readonly said: readonly Said[];
  readonly lines: readonly Line[];
  readonly facts: readonly string[];
  /** Failed steps and long waits. */
  readonly troubles: readonly string[];
}

export const REMARK_KINDS = ['liked', 'disliked', 'problems'] as const;
export interface Remark {
  /** Copied from a message of the User, letter by letter. */
  readonly words: string;
  readonly cause: string;
}
/** What the small model read in one piece of work. */
export interface Reading {
  readonly note: Readonly<Record<(typeof REMARK_KINDS)[number], readonly Remark[]>>;
  readonly slowed: readonly string[];
}
/** `person` is the User. `unsure` never counts as their words. */
export type Writer = 'person' | 'other' | 'unsure';
/** What the User wrote in one message, without the parts from somebody else and the uncertain ones. */
export interface OwnWords {
  readonly text: string;
  /** The same words, with a line of Panels at each place where a part was left out. */
  readonly with_gaps?: string;
  /** When the User sent it, in seconds. */
  readonly at: number;
  /** What the message answers, in words of Panels. Empty when it answers nothing. */
  readonly answers: string;
  /** Only the text that it answers. */
  readonly answered: string | null;
  /** The next text of an agent to the User, when the message has a link. It often says what the link shows. */
  readonly after_link?: string;
}
/** Own words from the database, with the work that they were said in. */
export interface KeptWords extends OwnWords {
  /** The title of the Ticket and its Project, or the name of the Manager. Null when nobody knows it. */
  readonly said_in: string | null;
  /** The Brief of the Ticket, as it is now. It can show that two names mean one thing. */
  readonly brief: string | null;
}
/** Exact words of one message, with who wrote them. */
export interface Piece {
  readonly text: string;
  readonly by: Writer;
}
