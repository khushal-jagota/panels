/**
 * Shows which words of the User did not count. It plays the kept answers of the models through the
 * functions of the learning, so it sees what the learning saw and asks no model.
 */
import type { Database } from '../../../core/database/contracts.ts';
import type { LessonNotUsed } from '../../contracts.ts';
import { REMARK_KINDS, type Piece, type Reading } from '../../learning/contracts.ts';
import { json_answer } from '../../learning/json_question.ts';
import { read_reading, reading_questions } from '../../learning/note.ts';
import { read_day_work, read_ticket_work } from '../../learning/records.ts';
import { who_wrote } from '../../learning/who_wrote.ts';
import type { PastWork } from './past_work.ts';

export interface KeptAnswer {
  readonly piece: string;
  readonly kind: 'writers' | 'reading';
  readonly answer: string;
}
export interface CheckedWords {
  readonly work: PastWork;
  /** Null when the work has no note yet. */
  readonly note: string | null;
  /** What the User wrote, before a model looked at it. */
  readonly messages: readonly { readonly at: number; readonly text: string }[];
  /** Null when the kept answers do not give the result of the learning again. */
  readonly found: {
    readonly said: readonly (readonly Piece[])[];
    readonly views: readonly string[];
    /** The small model gave these as a view, but they are not exact words of the User. */
    readonly not_exact: readonly string[];
  } | null;
  /** The check of the pages stopped these. */
  readonly stopped: readonly LessonNotUsed[];
}
const views_of = ({ note }: Reading) =>
  Object.values(note)
    .flat()
    .map(({ words }) => words);
/** The words of the User that are in no view, not even in part. */
const without_a_view = ({ said, views }: NonNullable<CheckedWords['found']>) =>
  said
    .flat()
    .filter(({ by }) => by === 'person')
    .map(({ text }) => text.trim())
    .filter((text) => text && !views.some((view) => view.includes(text) || text.includes(view)));

export async function check_words(
  database: Database,
  work: PastWork,
  kept: readonly KeptAnswer[],
  time_zone: string,
): Promise<CheckedWords> {
  const { subject_id, moment } = work;
  const { record, row } = database.read((sql) => ({
    record:
      work.kind === 'ticket'
        ? read_ticket_work(sql, subject_id, time_zone)
        : read_day_work(sql, subject_id, moment, time_zone),
    row: sql.get<{ note: string; not_used: string }>(
      `SELECT n.note,n.not_used FROM learning_notes n JOIN learning_work w ON w.note=n.note
       WHERE w.state='done' AND w.kind=? AND w.subject_id=? AND w.moment=?`,
      [work.kind, subject_id, moment],
    ),
  }));
  const play = async (answers: readonly KeptAnswer[]): Promise<CheckedWords['found']> => {
    const left = [...answers];
    const next = (kind: KeptAnswer['kind']) => {
      const one = left.shift();
      if (one?.kind !== kind) throw new Error('Not the next answer');
      return one.answer;
    };
    const said = await who_wrote(record.said, () => Promise.resolve(next('writers')));
    const read = reading_questions(record, said).map(() => next('reading'));
    if (left.length) throw new Error('Too many answers');
    const views = views_of(read_reading(read, said));
    const not_exact = read.flatMap((answer) => {
      const note = json_answer(answer).note as Readonly<Record<string, unknown>>;
      return REMARK_KINDS.flatMap((kind) => (Array.isArray(note[kind]) ? note[kind] : [])).filter(
        (item) =>
          !views_of(read_reading([JSON.stringify({ note: { liked: [item] } })], said)).length,
      );
    });
    return { said, views, not_exact: not_exact.map((item) => JSON.stringify(item)) };
  };
  // A try that failed left its answers before those of the good one.
  let found: CheckedWords['found'] = null;
  for (let from = kept.length - 1; from >= 0 && !found; from--)
    found = await play(kept.slice(from)).catch(() => null);
  return {
    work,
    note: row?.note ?? null,
    messages: record.said.map(({ at, text }) => ({ at, text })),
    found,
    stopped: row ? (JSON.parse(row.not_used) as LessonNotUsed[]) : [],
  };
}

const quoted = (text: string) =>
  text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
/** The text is for a person who looks for a real remark in it. */
export function words_report(all: readonly CheckedWords[]): {
  readonly text: string;
  readonly counts: Readonly<Record<string, number>>;
} {
  const has = (by: Piece['by']) => (pieces: readonly Piece[]) =>
    pieces.some((piece) => piece.by === by);
  const said = all.flatMap(({ found }) => found?.said ?? []);
  const counts = {
    pieces: all.length,
    not_known: all.filter(({ found }) => !found).length,
    without_a_view: all.filter(({ found }) => found?.views.length === 0).length,
    views: all.reduce((sum, { found }) => sum + (found?.views.length ?? 0), 0),
    words_without_a_view: all.reduce(
      (sum, { found }) => sum + (found ? without_a_view(found).length : 0),
      0,
    ),
    messages: said.length,
    messages_with_unsure: said.filter(has('unsure')).length,
    messages_with_other: said.filter(has('other')).length,
    not_exact: all.reduce((sum, { found }) => sum + (found?.not_exact.length ?? 0), 0),
    stopped_pages: all.reduce((sum, { stopped }) => sum + stopped.length, 0),
  };
  const text = all.flatMap(({ work, found, stopped }) => {
    const lines = [
      ...(found ? [] : ['The kept answers do not give the result again.']),
      ...(found?.said ?? []).flatMap((pieces, index) =>
        pieces.every(({ by }) => by === 'person')
          ? []
          : [`Message ${index + 1}:`, ...pieces.map(({ text, by }) => `${by}\n${quoted(text)}`)],
      ),
      ...(found?.not_exact ?? []).map((item) => `Not exact words: ${item}`),
      ...stopped.map((lesson) => `Stopped page: ${JSON.stringify(lesson)}`),
      ...(found?.views.length === 0 ? ['No view in the whole piece.'] : []),
      ...(found ? without_a_view(found) : []).map((text) => `No view:\n${quoted(text)}`),
    ];
    return lines.length
      ? [`## ${work.date} ${work.kind} ${work.subject_id}: ${work.title}`, ...lines]
      : [];
  });
  return { text: `${text.join('\n\n')}\n`, counts };
}
