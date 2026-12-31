import type { Line, OwnWords, Piece, Said, Work, WorkStage, Writer } from './contracts.ts';
import { local_time } from '../night.ts';
import { cut, framed_question } from './json_question.ts';
import { NAMES, written_after } from './answered.ts';
import { heading, list, paragraph, quotation, render_page, type PagePart } from './page_parts.ts';

const PART_CHARACTERS = 100_000;
/** The words of agents explain the User's words, so a long text of theirs is cut. */
const AGENT_TEXT = 1500;

const LINK = /https?:\/\//i;
const USERS_WORDS = heading(2, 'What the User said');
const NOTE_FIELDS = { type: 'source' } as const;
export const stage_name = ({ label, version }: WorkStage) =>
  version === null ? `stage ${label}` : `stage ${label}, version ${version}`;

/** The User's exact words stand on their own, because nothing can find them again in the page. */
export interface Note {
  readonly page: string;
  readonly own_words: readonly OwnWords[];
}

const LEFT_OUT: Readonly<Record<Exclude<Writer, 'person'>, string>> = {
  other: '[Here the User pasted words of somebody else.]',
  unsure: '[Here is a part that somebody else possibly wrote.]',
};
export interface PartLine {
  readonly at: number;
  readonly text: string;
  /** The User wrote a part of it themselves. */
  readonly has_own_words: boolean;
  /** The place in `said`, for a message of the User. */
  readonly message: number | null;
}
/** What only some parts of long work get. */
export interface PartExtra {
  readonly instruction: string;
  readonly context: string;
}
/**
 * The questions for the small model. Long work has more than one. Of a message of the User, it gets
 * only what the User wrote.
 */
export function reading_questions(
  work: Work,
  said_pieces: readonly (readonly Piece[])[],
  instruction: string,
  starts: string,
  part_characters = PART_CHARACTERS,
  extra: (part: number, parts: readonly (readonly PartLine[])[]) => PartExtra | null = () => null,
): string[] {
  let messages = 0;
  const lines = work.lines.map((line): PartLine => {
    const is_said = line.by === 'user' && line.text.trim();
    const message = is_said ? messages++ : null;
    const pieces = message === null ? [] : joined(said_pieces[message] ?? []);
    const text = is_said
      ? pieces.map(({ text, by }) => (by === 'person' ? text.trim() : LEFT_OUT[by])).join('\n')
      : cut(line.text, AGENT_TEXT);
    return {
      at: line.at,
      text: `### ${NAMES[line.by]}${line.about ? ` (${line.about})` : ''}\n${text}`,
      message,
      has_own_words: pieces.some(({ text, by }) => by === 'person' && text.trim()),
    };
  });
  const used = new Set(work.said.map(({ stage }) => stage));
  const about = [
    `# ${work.title}`,
    work.brief ? `## The Brief, by ${work.brief.by}\n${cut(work.brief.text, 8000)}` : '',
    ...work.stages
      .filter((stage) => used.has(stage) && stage.guidance)
      .map((stage) => `## The guidance of ${stage_name(stage)}\n${cut(stage.guidance, 3000)}`),
  ].filter(Boolean);
  const troubles = work.troubles.length
    ? `## Failed steps and long steps of the Worker\n${work.troubles.map((one) => `- ${one}`).join('\n')}`
    : '';
  const parts: PartLine[][] = [[]];
  let size = 0;
  for (const line of lines) {
    if (size + line.text.length > part_characters && parts.at(-1)!.length) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1)!.push(line);
    size += line.text.length;
  }
  return parts.map((part, index) => {
    const more = extra(index, parts);
    return framed_question(
      instruction + (more?.instruction ?? ''),
      [
        ...about,
        more?.context,
        `## What was said${parts.length > 1 ? `, part ${index + 1} of ${parts.length}` : ''}`,
        ...part.map(({ text }) => text),
        index === parts.length - 1 ? troubles : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      starts,
    );
  });
}

const PASTED = 'Somebody else wrote this. The User pasted it, and it is not their view:';
const UNCERTAIN = 'It is uncertain who wrote this. It does not count as words of the User:';
/** No quotation goes across a part that somebody else wrote. */
const NOT_IN_ONE_PIECE = ' \u0000 ';
/** Neighbors of one writer are one piece. */
function joined(pieces: readonly Piece[]): Piece[] {
  const parts: Piece[] = [];
  for (const { text, by } of pieces) {
    const last = parts.at(-1);
    if (last?.by === by) parts[parts.length - 1] = { text: last.text + text, by };
    else parts.push({ text, by });
  }
  return parts;
}
export const own_words_of = (pieces: readonly Piece[]): string =>
  joined(pieces)
    .filter(({ by }) => by === 'person')
    .map(({ text }) => text.trim())
    .join(NOT_IN_ONE_PIECE);
/** The words stay exact. A part that is not surely the User's gets a mark before it. */
const with_marks = (pieces: readonly Piece[]): PagePart[] =>
  joined(pieces).flatMap(({ text, by }) =>
    by === 'person'
      ? [quotation(text.trim())]
      : [paragraph(by === 'other' ? PASTED : UNCERTAIN), quotation(text.trim(), 2)],
  );

export function note_page(
  work: Work,
  remarks: readonly string[],
  /** The pieces of each message. */
  said_pieces: readonly (readonly Piece[])[],
  time_zone: string,
): Note {
  const said = work.said.flatMap((one: Said, index) => {
    const where = [
      one.about,
      one.stage && stage_name(one.stage),
      one.model && `model ${one.model}`,
      local_time(new Date(one.at * 1000), time_zone).date,
    ];
    return [
      heading(3, `${index + 1}. ${where.filter(Boolean).join(', ')}`),
      ...(one.answers ? [paragraph(one.answers.text)] : []),
      ...with_marks(said_pieces[index]!),
      ...(one.next && LINK.test(own_words_of(said_pieces[index]!))
        ? [paragraph(written_after(one.next))]
        : []),
    ];
  });
  const page = render_page(
    {
      ...NOTE_FIELDS,
      title: work.said.length ? `What the User said: ${work.title}` : work.title,
      date: work.date,
      [work.subject === 'ticket' ? 'ticket' : 'supervisor']: work.id,
      worker_type: work.worker_type,
    },
    [
      heading(2, 'What matters for later work'),
      paragraph(
        remarks.length
          ? 'A model chose these from the words below. The list can be wrong.'
          : 'A model found no view of the User in the words below.',
      ),
      list(remarks),
      USERS_WORDS,
      ...said,
    ],
    [
      ...(work.brief
        ? [heading(2, `The Brief, by ${work.brief.by}`), quotation(work.brief.text)]
        : []),
      ...work.stages
        .filter(({ guidance, questions }) => guidance || questions.length)
        .flatMap((stage) => [
          heading(2, `The guidance of ${stage_name(stage)}`),
          quotation(
            [stage.guidance, ...stage.questions.map((one) => `- ${one}`)]
              .filter(Boolean)
              .join('\n'),
          ),
        ]),
      heading(2, 'Facts'),
      list(work.facts),
      paragraph('The whole conversation and each proposal are kept with this page as raw data.'),
    ],
  );
  return {
    page,
    own_words: said_pieces
      .map((pieces, index) => {
        const { answers, at } = work.said[index]!;
        return {
          text: own_words_of(pieces),
          at,
          answers: answers?.text ?? '',
          answered: answers?.shown ?? null,
        };
      })
      .filter(({ text }) => text),
  };
}

/** Marks the saved words that the User removed. */
export const TAKEN_OUT = 'The User took this text out of the guidance by hand.';
/** What the person changed by hand counts as their words. It needs no model. */
export function edit_page(edit: {
  readonly date: string;
  readonly at: number;
  readonly worker_type: string;
  readonly type_label: string;
  readonly stage: WorkStage;
  readonly before: readonly string[];
  readonly after: readonly string[];
}): Note {
  const { before, after, stage } = edit;
  const removed = before.filter((line) => !after.includes(line)).join('\n');
  const added = after.filter((line) => !before.includes(line)).join('\n');
  const block = (title: string, text: string) => (text ? [heading(3, title), quotation(text)] : []);
  const page = render_page(
    {
      ...NOTE_FIELDS,
      title: `The User changed the guidance of ${stage.label} for ${edit.type_label}`,
      date: edit.date,
      worker_type: edit.worker_type,
      stage: stage.id,
      version: stage.version,
    },
    [
      USERS_WORDS,
      paragraph(
        `The User changed this text by hand in Settings, so the new text is their own words. It is ${stage_name(stage)} now. The reason is unknown.`,
      ),
      ...block('The User wrote', added),
      ...block('The User removed', removed),
    ],
    [
      heading(2, 'The text before'),
      quotation(before.join('\n')),
      heading(2, 'The text after'),
      quotation(after.join('\n')),
    ],
  );
  const own_words = [
    { text: added, answers: 'The User wrote this text by hand into the guidance.' },
    { text: removed, answers: TAKEN_OUT },
  ];
  return {
    page,
    own_words: own_words
      .filter(({ text }) => text)
      .map((one) => ({ ...one, at: edit.at, answered: null })),
  };
}

/** One answer of GBrain can hold 1 MB, so a long original is in parts. */
const RAW_CHARACTERS = 400_000;
export function original_parts(lines: readonly Line[]): Line[][] {
  const parts: Line[][] = [[]];
  let size = 0;
  for (const line of lines) {
    if (size + line.text.length > RAW_CHARACTERS && parts.at(-1)!.length) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1)!.push(line);
    size += line.text.length;
  }
  return parts;
}
export function text_parts(text: string): string[] {
  const parts: string[] = [];
  for (let from = 0; from < text.length; from += RAW_CHARACTERS)
    parts.push(text.slice(from, from + RAW_CHARACTERS));
  return parts;
}
