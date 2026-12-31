/** All that the shared part and a place know about each other. */
export interface PlaceMessage {
  readonly id: string;
  readonly text: string;
  readonly written_at: number;
  readonly files?: readonly PlaceFile[];
  /** The ID of the message that the User changed. `text` is its new text, and `id` names this change. */
  readonly edit_of?: string;
}
/** `not_taken` says to the User why. */
export type Taken = 'taken' | 'refused' | { readonly not_taken: string };
export interface PlaceFile {
  readonly name: string;
  /** The media type of a recording of the User's voice. */
  readonly voice?: string;
  load(): Promise<{ readonly byte_count: number; readonly bytes: AsyncIterable<Uint8Array> }>;
}
/** The service will never give this file. The User reads the message. */
export class FileNotLoaded extends Error {}

export interface CardButton {
  readonly id: string;
  readonly label: string;
  readonly look?: 'yes' | 'no';
}
export interface CardLink {
  readonly label: string;
  readonly url: string;
}
export interface PlaceCard {
  readonly id: string;
  /** The whole Markdown text. The buttons stand under its end. */
  readonly text: string;
  /** They stand before the text. */
  readonly files: readonly PlaceFile[];
  readonly buttons: readonly CardButton[];
  readonly link: CardLink | null;
}
/** What a card asks for after a press, for example the words of a Send back. */
export interface CardForm {
  readonly title: string;
  readonly submit: string;
  readonly fields: readonly CardField[];
}
/** The User gives a choice, words or files, in each form that the field takes. */
export interface CardField {
  readonly id: string;
  readonly label: string;
  readonly choices: readonly { readonly id: string; readonly label: string }[];
  readonly several: boolean;
  readonly words: boolean;
  readonly files: boolean;
  readonly optional: boolean;
  readonly initial?: string;
}
export interface FieldValue {
  readonly chosen: readonly string[];
  readonly words: string;
  readonly files: readonly PlaceFile[];
}
export type FormValues = Readonly<Record<string, FieldValue>>;
export interface CardPress {
  readonly card_id: string;
  readonly button_id: string;
  /** Null for the press itself. */
  readonly values: FormValues | null;
}
/** A word such as `stop`. The message holds what the User wrote after it. */
export interface PlaceCommand {
  readonly name: string;
  readonly message: PlaceMessage;
}
/** The card itself shows what an answer did. A notice says why a press did nothing. */
export type Pressed = 'done' | { readonly form: CardForm } | { readonly notice: string };

export interface Place {
  open(from: {
    take(message: PlaceMessage): Promise<Taken>;
    press(press: CardPress): Promise<Pressed>;
    /** Null when it is no command, but a message. */
    command(command: PlaceCommand): Promise<Exclude<Pressed, { form: CardForm }> | null>;
    not_before: number | null; // the time of the last restore
  }): void;
  /** Ends when the text and the files are there. The same ID is there one time. */
  post(id: string, text: string, files: readonly PlaceFile[]): Promise<void>;
  /** The handle finds the card again. Null when the service refused the card, and then a line says so. */
  show(card: PlaceCard): Promise<string | null>;
  /** The card gets the result under its text, and only these buttons stay. */
  change(handle: string, result: string, buttons: readonly CardButton[]): Promise<void>;
  close(): Promise<void>; // also ends a post that waits
}
/** The shared part gives it to a place when it makes the place. */
export interface Saved {
  read(): string | null;
  write(value: string | null): void; // the first value starts a new link at "now". Null ends the link.
}
