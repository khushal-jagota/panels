import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Act, Change, Line, Stopped } from '../../things/index.ts';

/** Carries the answer out of a change that does not go in. Nothing of it stays written. */
export class Stop extends Error {
  readonly answer: Stopped;
  constructor(answer: Stopped) {
    super('a change did not go in');
    this.answer = answer;
  }
}
export const refuse = (why: string): never => {
  throw new Stop({ is: 'refused', why });
};
/** Somebody took it away. It stops alone, so the other changes of the call go in. */
export const gone = (): never => {
  throw new Stop({ is: 'changed_since', now: null });
};

export interface Writing {
  readonly tx: TransactionSql;
  readonly act: Act;
  readonly change: Change;
  /** In seconds. */
  readonly now: number;
}
/** One kind of thing as a whole, in the form in which somebody makes it. */
export interface Made {
  read(raw: unknown): unknown;
  /** Null: there is none. */
  now(sql: ReadSql, id: string): unknown;
  /** Gives back what then stands there, with each id and each order. */
  make(writing: Writing, id: string, raw: unknown): unknown;
  /** Only if it stands as somebody made it. */
  take_away(writing: Writing, id: string): void;
}
/** One property of one thing. */
export interface Property<Data = unknown> {
  readonly now: Data;
  readonly what?: Line['what'];
  read(raw: unknown): Data;
  write(wants: Data): { readonly after: unknown; readonly more_lines?: readonly Line[] };
}
export const unknown_property = (name: string): never =>
  refuse(`The notebook has no "${name}" to change here.`);
/** The id in a name such as `value:<id>`, or null. */
export const id_in = (name: string, start: string): string | null =>
  name.startsWith(`${start}:`) ? name.slice(start.length + 1) : null;
