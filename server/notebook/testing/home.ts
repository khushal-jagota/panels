/** A home with invented data for the tests of the notebook. */
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Clock } from '../../core/clock.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import {
  notebook_request,
  type NewPage,
  type NotebookChange,
  type NotebookReads,
  type Value,
} from '../../shared/notebook.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import { notebook_parts } from '../../notebook_parts.ts';
import { Things, type Act, type Change, type Person } from '../../things/index.ts';
import {
  notebook,
  notebook_resources,
  notebook_writer,
  seed_first_labels,
  type NotebookParts,
} from '../index.ts';

export const mira: Person = { kind: 'person', id: 'person_mira' };
export const act = (): Act => ({ id: randomUUID(), by: { who: mira, for_whom: null } });
const START = Date.parse('2027-01-12T10:00:00Z') / 1000;

export function home(parts: NotebookParts = notebook_parts) {
  const database = fixture();
  database.write(seed_first_labels);
  const time = { now: START };
  const clock = { nowUnix: () => time.now } as Clock;
  const things = new Things(database, clock, {
    kinds: parts.kinds,
    writers: { notebook: notebook_writer(clock, parts) },
  });
  const send = (changes: readonly NotebookChange[], way: Partial<Change> = {}, one = act()) =>
    things.change(
      one,
      changes.map((change, number) => ({ ...change, ...way, number })),
    );
  const answers = async (changes: readonly NotebookChange[], way: Partial<Change> = {}) =>
    [...(await send(changes, way)).values()].map(({ is }) => is);
  /** Turns the lines of an act around, as the undo of Things will do. */
  const undo = async (done: Act, about: { kind: string; id: string }) => {
    const lines = database
      .read((sql) => things.history(sql, mira, about, { limit: 100 }))
      .filter((line) => line.act === done.id);
    const way_back = { is: 'undo', act: done.id } as const;
    return [
      ...(
        await things.change(
          act(),
          lines.map(({ writer, about: of, before, after }, number) => ({
            number,
            writer,
            about: of,
            saw: after,
            wants: before,
            way_back,
          })),
        )
      ).values(),
    ].map(({ is }) => is);
  };
  const page = (id: string) => database.read((sql) => notebook.read(sql, mira, [id]))[0]!;
  const tree = (open: string[] = [], down_to: string | null = null) =>
    database.read((sql) => read(sql, 'tree', { open, down_to }).pages);
  return { database, time, things, send, answers, undo, page, tree };
}
export function read<Name extends keyof NotebookReads>(
  sql: ReadSql,
  name: Name,
  question: NotebookReads[Name]['question'],
  parts: NotebookParts = notebook_parts,
): NotebookReads[Name]['answer'] {
  const key = notebook_request(name, question).path;
  const request = { headers: {}, raw: { rawHeaders: [] } } as unknown as FastifyRequest;
  return notebook_resources(parts).capture(sql, request, key)!.read() as never;
}
export const about = <Kind extends string, Name extends string | null, Id extends string | null>(
  kind: Kind,
  id: Id,
  field: Name,
) => [{ kind, id, part: null, field }] as const;
export const new_page = (
  id: string,
  name: string,
  more: Partial<NewPage> = {},
): NotebookChange => ({
  writer: 'notebook',
  about: about('page', id, null),
  saw: null,
  wants: { name, place: { before: null, parent_id: null }, in_lists: [], values: {}, ...more },
});
export const set = (
  id: string,
  field: string,
  saw: Value | null,
  wants: Value | null,
): NotebookChange => ({
  writer: 'notebook',
  about: about('page', id, `value:${field}`),
  saw,
  wants,
});
export const words = (text: string): Value => ({ is: 'written', words: text });
