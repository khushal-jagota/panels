import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Act, Change, Line, Stopped, Thing, ThingAddress } from '../../things/index.ts';
import type { NotebookParts } from '../contracts.ts';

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
  readonly parts: NotebookParts;
  /** The pages whose marked days changed. `days.ts` fills it. */
  readonly days: Set<string>;
}
/** One kind of thing as a whole, in the form in which somebody makes it. */
export interface Made {
  read(raw: unknown): unknown;
  /** Null: there is none. */
  now(sql: ReadSql, id: string): unknown;
  make(writing: Writing, id: string, raw: unknown): Done;
  /** Only if it stands as somebody made it. */
  take_away(writing: Writing, id: string): void;
}
export interface Done {
  /** What then stands there, with each id and each order. */
  readonly after: unknown;
  /** Lines of what came with it. They go in before its own. */
  readonly more_lines?: readonly Line[];
  /** Each other thing that shows the change, such as the list of a row. Its history names it too. */
  readonly also?: readonly (Thing | ThingAddress)[];
}
/** One property of one thing. */
export interface Property<Data = unknown> {
  readonly now: Data;
  readonly what?: Line['what'];
  read(raw: unknown): Data;
  write(wants: Data): Done;
}
/** What a line is about: the thing that changed, and then each other one that shows it, once. */
export const about_all = (
  thing: Thing,
  field: string | null,
  also: readonly Thing[] = [],
): Line['about'] =>
  [thing, ...also]
    .filter(
      ({ kind, id }, at, all) => at === all.findIndex((one) => one.kind === kind && one.id === id),
    )
    .map(({ kind, id }) => ({ kind, id, part: null, field }));
export const unknown_property = (name: string): never =>
  refuse(`The notebook has no "${name}" to change here.`);
/** The id in a name such as `value:<id>`, or null. */
export const id_in = (name: string, start: string): string | null =>
  name.startsWith(`${start}:`) ? name.slice(start.length + 1) : null;
