import { PlannerError } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  Act,
  ActAnswer,
  Change,
  ChangeAnswer,
  Described,
  HistoryEntry,
  Kind,
  Line,
  Stopped,
  Thing,
  Viewer,
  WayIn,
  Writer,
  WrittenThing,
} from './contracts.ts';
import { ids_that_lead_to, MERGE_WRITER, merge_writer, thing_that_stays } from './ids/merges.ts';
import { keep_outside_id, thing_with_outside_id } from './ids/outside.ts';
import * as record from './record/data.ts';

/** What the parts hand in when the home starts. */
export interface ThingParts {
  readonly kinds: Readonly<Record<string, Kind>>;
  readonly writers: Readonly<Record<string, Writer>>;
}
const NOT_BUILT = 'The row of changes that go out is not built yet.';
type Stops = ReadonlyMap<number, Stopped>;
/** Takes back what was written in this call, and carries the answers out of the open write. */
class NothingWentIn extends Error {
  readonly answers: ActAnswer;
  constructor(answers: ActAnswer) {
    super('nothing of this call went in');
    this.answers = answers;
  }
}

export class Things implements WayIn {
  readonly #database: Database;
  readonly #clock: Clock;
  readonly #kinds: Readonly<Record<string, Kind>>;
  readonly #writers: Readonly<Record<string, Writer>>;
  constructor(database: Database, clock: Clock, parts: ThingParts) {
    this.#database = database;
    this.#clock = clock;
    this.#kinds = parts.kinds;
    this.#writers = {
      ...parts.writers,
      [MERGE_WRITER]: merge_writer((work) => database.read(work)) as Writer,
    };
  }

  // ---- The way in ------------------------------------------------------------------------------

  async change(act: Act, changes: readonly Change[]): Promise<ActAnswer> {
    this.#require_valid(changes);
    const fresh = this.#database.read((sql) => not_saved_yet(sql, act, changes));
    const stops = new Map<number, Stopped>();
    for (const [writer, own] of by_writer(fresh)) {
      const answers = await this.#writer(writer).check(act.by, own);
      own.forEach(({ number }, index) => {
        const answer = answers[index]!;
        if (answer.is !== 'clear') stops.set(number, answer);
        else if (answer.uses) throw new Error(NOT_BUILT);
      });
      require_whole_groups(writer, own, stops);
    }
    const halted = this.#halted(fresh, stops);
    const clear = halted ? [] : fresh.filter(({ number }) => !stops.has(number));
    return this.#database.write((tx) => {
      const written = this.apply(tx, act, clear);
      // The same call can have come twice and gone in while this one was checked.
      return in_order(changes, [saved(tx, act, changes), written, halted ?? stops]);
    });
  }

  apply(tx: TransactionSql, act: Act, changes: readonly Change[]): ActAnswer {
    this.#require_valid(changes);
    const fresh = not_saved_yet(tx, act, changes);
    let answers: ActAnswer;
    try {
      answers = tx.savepoint((inner) => this.#write(inner, act, fresh));
    } catch (error) {
      if (!(error instanceof NothingWentIn)) throw error;
      answers = error.answers;
    }
    if (!act.more_comes) record.finish_act(tx, act);
    return in_order(changes, [saved(tx, act, changes), answers]);
  }

  #write(tx: TransactionSql, act: Act, changes: readonly Change[]): Stops {
    const now = this.#clock.nowUnix();
    const stops = new Map<number, Stopped>();
    for (const [name, own] of by_writer(changes)) {
      const written = this.#writer(name).write(tx, act, own);
      for (const [number, answer] of written.stopped) stops.set(number, answer);
      require_whole_groups(name, own, stops);
      const went_in = own.filter(({ number }) => !stops.has(number));
      if (!went_in.length) continue;
      record.save_act(tx, act, now);
      const groups = new Map(own.map(({ number, together }) => [number, together]));
      for (const line of written.lines) {
        if (line.goes_out) throw new Error(NOT_BUILT);
        const together = groups.get(line.change) ?? line.together;
        record.add_line(tx, act.id, name, { ...line, together }, now);
      }
      for (const thing of written.things)
        if (thing.outside_id !== undefined) keep_outside_id(tx, thing as Required<WrittenThing>);
      const lines = Map.groupBy(written.lines, ({ change }) => change);
      for (const change of went_in)
        record.save_answer(tx, act.id, change.number, things_of(change, lines.get(change.number)));
    }
    const halted = this.#halted(changes, stops);
    if (halted) throw new NothingWentIn(halted);
    return stops;
  }

  /**
   * The answers if nothing of this call can go in: a change is not clear, or our own data refuses
   * one. An outside service answers for each thing alone, so its refusal stops no other change.
   */
  #halted(changes: readonly Change[], stops: Stops): ActAnswer | null {
    const cause = changes.find(({ number, writer }) => {
      const is = stops.get(number)?.is;
      return is === 'choose' || (is === 'refused' && 'no' in this.#writer(writer).outside);
    });
    if (!cause) return null;
    const why = `Nothing was saved, because change ${cause.number} did not go in.`;
    return new Map(
      changes.map(({ number }) => [number, stops.get(number) ?? { is: 'refused', why }]),
    );
  }

  #writer(name: string): Writer {
    const writer = Object.hasOwn(this.#writers, name) ? this.#writers[name] : undefined;
    if (!writer) throw new PlannerError('validation', 'unknown writer of changes', { name });
    return writer;
  }
  #require_valid(changes: readonly Change[]): void {
    for (const { writer } of changes) this.#writer(writer);
    if (new Set(changes.map(({ number }) => number)).size !== changes.length)
      throw new PlannerError('validation', 'two changes of one call have the same number');
  }

  // ---- Reads -----------------------------------------------------------------------------------

  /** One answer for each thing, in the same order. After a merge it is about the one that stays. */
  describe(sql: ReadSql, viewer: Viewer, things: readonly Thing[]): Described[] {
    const stay = things.map((thing) => thing_that_stays(sql, thing));
    const answers = new Map(
      [...Map.groupBy(stay, ({ kind }) => kind)].map(([name, own]) => {
        const kind = this.#kind(name);
        const visible = kind.can_see(sql, viewer, [...new Set(own.map(({ id }) => id))]);
        return [name, kind.describe(sql, viewer, [...visible])] as const;
      }),
    );
    return stay.map((thing) => ({
      thing,
      ...(answers.get(thing.kind)!.get(thing.id) ?? { is: 'gone' }),
    }));
  }
  /**
   * What changed this thing and those that became one with it, the newest first. Give the last
   * `line_id` to go on from there.
   */
  history(
    sql: ReadSql,
    viewer: Viewer,
    thing: Thing,
    { limit, before_line = null }: { limit: number; before_line?: number | null },
  ): HistoryEntry[] {
    const stays = thing_that_stays(sql, thing);
    if (!this.#kind(stays.kind).can_see(sql, viewer, [stays.id]).has(stays.id)) return [];
    const ids = ids_that_lead_to(sql, stays);
    return record.lines_about(sql, stays.kind, ids, limit, before_line);
  }
  /** Our id for each outside id that we know. */
  known(sql: ReadSql, kind: string, outside_ids: readonly string[]): Map<string, string> {
    const found = new Map<string, string>();
    for (const outside_id of outside_ids) {
      const id = thing_with_outside_id(sql, kind, outside_id);
      if (id !== null) found.set(outside_id, thing_that_stays(sql, { kind, id }).id);
    }
    return found;
  }
  #kind(name: string): Kind {
    const kind = Object.hasOwn(this.#kinds, name) ? this.#kinds[name] : undefined;
    if (!kind) throw new PlannerError('validation', 'unknown kind of thing', { name });
    return kind;
  }

  // ---- What is no change -----------------------------------------------------------------------

  /** For a part that made ids before it had this record. */
  hand_over_ids(tx: TransactionSql, things: readonly Required<WrittenThing>[]): void {
    for (const thing of things) keep_outside_id(tx, thing);
  }
  /** Takes the words of these things out of the record. Their ids, and who and when, stay. */
  forget(tx: TransactionSql, things: readonly Thing[]): void {
    for (const thing of things) record.forget_words(tx, thing.kind, ids_that_lead_to(tx, thing));
  }
}

const by_writer = (changes: readonly Change[]) => Map.groupBy(changes, ({ writer }) => writer);
function not_saved_yet(sql: ReadSql, act: Act, changes: readonly Change[]): Change[] {
  record.require_own_act(sql, act);
  return changes.filter(({ number }) => record.saved_things(sql, act.id, number) === null);
}
function saved(sql: ReadSql, act: Act, changes: readonly Change[]): ActAnswer {
  const answers = new Map<number, ChangeAnswer>();
  for (const { number } of changes) {
    const things = record.saved_things(sql, act.id, number);
    if (things !== null) answers.set(number, { is: 'saved', things });
  }
  return answers;
}
/** For each change the first answer that there is. */
function in_order(changes: readonly Change[], answers: readonly ActAnswer[]): ActAnswer {
  return new Map(
    changes.map(({ number }) => [number, answers.find((some) => some.has(number))!.get(number)!]),
  );
}
/** The things that the change names, and the new ones that its lines name. */
function things_of({ about }: Change, lines: readonly Line[] = []): Thing[] {
  const named = [...about, ...lines.flatMap((line) => line.about)];
  const things = new Map<string, Thing>();
  for (const { kind, id } of named) if (id !== null) things.set(`${kind} ${id}`, { kind, id });
  return [...things.values()];
}
/** Half of a group is worse than none of it, and only its writer can stop all of it. */
function require_whole_groups(writer: string, changes: readonly Change[], stops: Stops): void {
  for (const [together, group] of Map.groupBy(changes, (change) => change.together)) {
    if (together === undefined) continue;
    const stopped = group.filter(({ number }) => stops.has(number)).length;
    if (stopped > 0 && stopped < group.length)
      throw new Error(`The writer ${writer} stopped only a part of the group ${together}.`);
  }
}
