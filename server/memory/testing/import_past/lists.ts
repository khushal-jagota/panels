/**
 * Three lists for a person who checks the lessons: those from a short answer, the words that became
 * no lesson, and all lessons with their words. The marks right, wrong and missed come from a file.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database, ReadSql } from '../../../core/database/contracts.ts';
import { conversation_event_payload_from_canonical_json } from '../../../conversation/record/codec.ts';
import { message_content_text } from '../../../conversation/message_content.ts';
import type { ConversationEventKind } from '../../../conversation/events.ts';
import type { OwnWords } from '../../learning/contracts.ts';
import { place_of, plain } from '../../learning/exact_words.ts';
import { one_line } from '../../learning/page_parts.ts';
import { above_timeline, IS_JOINED } from '../../learning/pages.ts';
import type { CheckedWords } from './check_words.ts';
import type { RunItem, StoppedLesson } from './compare.ts';

const SHORT_ANSWER_WORDS = 12;
/** The text of a stage comes from its lessons and from all taste pages. */
const who_gets = (id: string) => {
  const [folder, type, stage] = id.split('/');
  const worker =
    folder === 'taste'
      ? 'The Worker of each stage: the text of a stage can use it.'
      : `The Worker of ${escaped(type!)}, ${escaped(stage!)}: the text of this stage can use it.`;
  return `${worker} Also each agent that searches for it or writes one of its names.`;
};
/** The learning can cut a long text, so only the start must be the same. */
const SAME_START = 100;

/** Each kind of loss has its own part in the second list. */
const LOSSES = {
  missed: 'A remark is lost for another reason',
  missed_proposal:
    'A remark about a proposal is lost, because the learning did not see the proposal',
  reason_lost: 'The lesson is right, but its reason is lost',
} as const;
export interface Mark {
  readonly id: string;
  /** `nothing` is for words that I read and that are no clear remark. */
  readonly mark: 'right' | 'wrong' | keyof typeof LOSSES | 'nothing' | 'stop_right' | 'stop_wrong';
  readonly why?: string;
  /** For a right lesson: the words of the User that only its quotation has, and not its text. */
  readonly only_quoted?: string;
  readonly out_of_date?: OutOfDate;
}
/** A lesson about something that Panels no longer has. */
interface OutOfDate {
  readonly what: string;
  /** `name` is for a rule that still holds as it is, under a name that is gone. */
  readonly extent: keyof typeof EXTENTS;
  /** The part that still holds. */
  readonly holds?: string;
}
const EXTENTS = { whole: 'the whole lesson', part: 'a part', name: 'only a name' } as const;
/** What the second reader said about a page. */
export interface ReaderAnswer {
  readonly piece: string;
  readonly title: string;
  readonly text: string;
  readonly answer: string;
}
interface Before {
  readonly text: string;
  readonly seconds: number;
  /** A text in the chat stands here only when nothing went to the User. */
  readonly what: 'message' | 'proposal' | 'chat';
}
interface Talk {
  /** What the learning took as the text that the words answer. */
  readonly message: OwnWords | null;
  /** From the conversation itself: what went to the User since their last answer, the newest first. */
  readonly before: readonly Before[];
}
interface LessonWords extends Talk {
  readonly words: string;
  readonly note: string;
}
interface Lesson {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly said: readonly LessonWords[];
}
interface NotUsed {
  readonly id: string;
  readonly subject: CheckedWords['work'];
  readonly work: string;
  readonly words: string;
  readonly why: string;
  readonly talk: Talk;
}

const REMARK = /^- \*\*[^*]+\*\* \| \[\[([^\]]+)\]\].*?["“](.+)["”] \[Source: User\b[^\]]*\]\.?$/i;
const title_of = (page: string) =>
  one_line(/^title:(.*(?:\n[ \t]+.*)*)/m.exec(page)?.[1] ?? '')
    .replace(/^[>|][-+]? /, '')
    .replace(/^(['"])(.*)\1$/, '$2');
/** What changed is new to read, so its old mark does not count. */
const with_version = (id: string, ...parts: readonly string[]) =>
  `${id}#${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 6)}`;
const item_of = ({ kind, subject_id, moment }: CheckedWords['work']) =>
  `${kind} ${subject_id} ${moment}`;
const word_count = (text: string) => text.match(/[\p{L}\p{N}'’]+/gu)?.length ?? 0;
const is_short_answer = ({ words, message, before }: LessonWords) =>
  word_count(words) <= SHORT_ANSWER_WORDS && (!!message?.answered || before.length > 0);

/** Does not use what the learning found, so that a wrong message before an answer shows here. */
function messages_before(sql: ReadSql, note: string, at: number): Before[] {
  const said = sql.get<{ conversation_id: string; sequence: number }>(
    `SELECT e.conversation_id,e.sequence FROM conversation_events e
     WHERE e.created_at=? AND e.kind IN ('prompt','user_input_answered') AND e.conversation_id IN (
       SELECT t.conversation_id FROM ticket_conversations t
         JOIN learning_work w ON w.kind='ticket' AND w.subject_id=t.ticket_id WHERE w.note=?
       UNION SELECT c.conversation_id FROM conversation_history_catalog c
         JOIN learning_work w ON w.kind='day' AND w.subject_id=c.owner_id WHERE w.note=?)
     ORDER BY e.sequence DESC LIMIT 1`,
    [at, note, note],
  );
  if (!said) return [];
  const rows = sql.all<{ kind: ConversationEventKind; payload: string; created_at: number }>(
    `SELECT kind,payload,created_at FROM conversation_events
     WHERE conversation_id=? AND sequence<? AND kind IN
       ('prompt','user_input_answered','agent_message','message_to_owner','user_input_requested',
        'proposal_filed')
     ORDER BY sequence DESC`,
    [said.conversation_id, said.sequence],
  );
  const to_user: Before[] = [];
  let chat: Before | null = null;
  for (const { kind, payload, created_at } of rows) {
    if (kind === 'proposal_filed') {
      const { text } = JSON.parse(payload) as { text?: string | null };
      to_user.push({
        text: text ?? 'No step shows the exact text of this proposal.',
        seconds: at - created_at,
        what: 'proposal',
      });
      continue;
    }
    const event = conversation_event_payload_from_canonical_json(kind, payload);
    const one = (text: string, what: Before['what']) => ({ text, seconds: at - created_at, what });
    if (
      event.kind === 'user_input_answered' ||
      (event.kind === 'prompt' && !event.system_generated && event.sender?.kind === 'owner')
    )
      break;
    if (event.kind === 'message_to_owner')
      to_user.push(one(message_content_text(event.content), 'message'));
    if (event.kind === 'user_input_requested')
      to_user.push(one(event.questions.map(({ question }) => question).join('\n'), 'message'));
    if (event.kind === 'agent_message' && !chat)
      chat = one(message_content_text(event.content), 'chat');
  }
  if (to_user.length) return to_user;
  return chat ? [chat] : [];
}

const own_words = (sql: ReadSql, note: string): OwnWords[] => {
  const row = sql.get<{ own_words: string }>('SELECT own_words FROM learning_notes WHERE note=?', [
    note,
  ]);
  return row ? (JSON.parse(row.own_words) as OwnWords[]) : [];
};

function read_lessons(database: Database, folder: string): Lesson[] {
  const names = ['lessons', 'taste'].flatMap((kind) =>
    existsSync(join(folder, kind))
      ? readdirSync(join(folder, kind), { recursive: true, encoding: 'utf8' }).map((name) =>
          join(kind, name),
        )
      : [],
  );
  return database.read((sql) =>
    names
      .filter((name) => name.endsWith('.md') && !name.includes(IS_JOINED))
      .sort()
      .map((name) => {
        const page = readFileSync(join(folder, name), 'utf8');
        const [title, text] = [title_of(page), one_line(above_timeline(page))];
        const said = page.split('\n').flatMap((line): LessonWords[] => {
          const [, note, words] = REMARK.exec(line) ?? [];
          if (!note || !words) return [];
          const message =
            own_words(sql, note).findLast((one) => place_of(one.text, words) !== null) ?? null;
          const before = message ? messages_before(sql, note, message.at) : [];
          return [{ words, note, message, before }];
        });
        return { id: with_version(name.slice(0, -3), title, text), title, text, said };
      }),
  );
}

export const share_words = (one: string, other: string) => {
  const [a, b] = [plain(one), plain(other)];
  return place_of(a, b) !== null || place_of(b, a) !== null;
};
/** Each sentence that is in no lesson, with the last step that it reached. */
function not_used(
  sql: ReadSql,
  checked: readonly CheckedWords[],
  lessons: readonly Lesson[],
): NotUsed[] {
  const in_lessons = Map.groupBy(
    lessons.flatMap(({ said }) => said),
    ({ note }) => note,
  );
  return checked.flatMap(({ work, note, messages, found, stopped }) => {
    const name = `${work.date} ${work.title}`;
    const id = (message: number, piece: number, why: string) =>
      with_version(`${work.subject_id}/${work.moment}/${message + 1}.${piece + 1}`, why);
    const own = note ? own_words(sql, note) : [];
    const talk = (index: number): Talk => {
      const at = messages[index]!.at;
      return {
        message: own.find((one) => one.at === at) ?? null,
        before: note ? messages_before(sql, note, at) : [],
      };
    };
    if (!note || !found) {
      const why = note
        ? 'not known, because the kept answers do not give the result again'
        : 'no note';
      return messages.map(({ text: words }, at) => ({
        id: id(at, 0, why),
        subject: work,
        work: name,
        words,
        why,
        talk: talk(at),
      }));
    }
    const used = in_lessons.get(note) ?? [];
    const why = (words: string, by: string): string | null => {
      if (by === 'other') return 'not in the note, because it counts as a text of somebody else';
      if (by === 'unsure') return 'not in the note, because it is unsure who wrote it';
      if (used.some((one) => share_words(words, one.words))) return null;
      if (stopped.some(({ said }) => said.some((one) => share_words(words, one.words))))
        return 'stopped by the second reader';
      return found.views.some((view) => share_words(words, view))
        ? 'no lesson written, although the note has it as a view'
        : 'no lesson written, and the small model saw no view in it';
    };
    return found.said.flatMap((pieces, message) =>
      pieces.flatMap(({ text, by }, piece) => {
        const words = text.trim();
        const reason = /[\p{L}\p{N}]/u.test(words) ? why(words, by) : null;
        return reason
          ? [
              {
                id: id(message, piece, reason),
                subject: work,
                work: name,
                words,
                why: reason,
                talk: talk(message),
              },
            ]
          : [];
      }),
    );
  });
}

export const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`).replace(/\n/g, '<br>');
export const table = (heads: readonly string[], rows: readonly (readonly string[])[]) =>
  rows.length
    ? `<table><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr>${rows
        .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
        .join('\n')}</table>`
    : '<p>None.</p>';
export const PAGE_STYLE = `body{font:16px/1.5 system-ui;margin:2rem auto;max-width:76rem;padding:0 1rem;color:#1d1d1f;background:#fff}
table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #ccc;padding:.6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#f3f3f5}small{color:#666}q{font-weight:600}.wrong,.missed,.missed_proposal,.reason_lost{color:#b00020}.taken{background:#fff3b0}`;

export function three_lists(
  database: Database,
  /** The folder of the copy. */
  home: string,
  checked: readonly CheckedWords[],
  marks: readonly Mark[],
  reader: readonly ReaderAnswer[] = [],
): {
  /** For the person who checks. */
  readonly html: string;
  /** What has no mark yet, for the one who reads first. */
  readonly to_mark: string;
  readonly counts: Readonly<Record<string, number>>;
  /** For the comparison with another run. */
  readonly items: readonly RunItem[];
} {
  const lessons = read_lessons(database, join(home, 'memory/pages'));
  const words = database.read((sql) => not_used(sql, checked, lessons));
  const mark_of = new Map(marks.map((one) => [one.id, one]));
  const marked = (all: readonly { id: string }[], mark: Mark['mark']) =>
    all.filter(({ id }) => mark_of.get(id)?.mark === mark).length;
  const losses = Object.entries(LOSSES).map(([kind, title]) => ({
    kind,
    title,
    found: words.filter(({ id }) => mark_of.get(id)?.mark === kind),
  }));
  const in_part = lessons.flatMap((one) => {
    const words = mark_of.get(one.id)?.only_quoted;
    return words ? [{ ...one, words }] : [];
  });
  const stopped_in = ({ work, stopped }: CheckedWords): StoppedLesson[] =>
    stopped.map((lesson) => {
      const { title, text, said, why = 'meaning' }: typeof lesson & { why?: string } = lesson;
      const words = said.map((one) => one.words);
      const id = with_version(
        `stopped/${item_of(work).replaceAll(' ', '/')}`,
        title,
        text,
        ...words,
      );
      const mark = mark_of.get(id);
      const answers = reader.filter(
        (one) => one.piece === item_of(work) && one.title === title && one.text === text,
      );
      return {
        ...{ id, title, text, words, why },
        // The last answer stopped it.
        reason: answers.at(-1)?.answer ?? null,
        ...(mark ? { mark } : {}),
      };
    });
  const stopped = checked.flatMap(stopped_in);
  const out_of_date = lessons.flatMap((one) => {
    const old = mark_of.get(one.id)?.out_of_date;
    return old ? [{ ...one, old }] : [];
  });
  const lost = losses.reduce((sum, { found }) => sum + found.length, 0);
  const short = lessons.filter(({ said }) => said.some(is_short_answer));
  const counts = {
    lessons: lessons.length,
    lessons_from_a_short_answer: short.length,
    words_in_no_lesson: words.length,
    right: marked(lessons, 'right'),
    wrong: marked(lessons, 'wrong'),
    lost,
    only_a_part: in_part.length,
    stopped: stopped.length,
    stop_right: marked(stopped, 'stop_right'),
    stop_wrong: marked(stopped, 'stop_wrong'),
    out_of_date: out_of_date.length,
    ...Object.fromEntries(
      Object.keys(EXTENTS).map((extent) => [
        `out_of_date_${extent}`,
        out_of_date.filter(({ old }) => old.extent === extent).length,
      ]),
    ),
    ...Object.fromEntries(losses.map(({ kind, found }) => [kind, found.length])),
    not_read_yet: [...lessons, ...words, ...stopped].filter(({ id }) => !mark_of.has(id)).length,
  };
  const mark = ({ id }: { id: string }) => {
    const one = mark_of.get(id);
    return `<b class="${one?.mark ?? ''}">${one?.mark.replace('_', ' ') ?? 'not read yet'}</b><br>${escaped(one?.why ?? '')}${one?.out_of_date ? `<br><b>out of date</b><br>${escaped(one.out_of_date.what)}` : ''}`;
  };
  const lesson = ({ id, title, text }: Lesson) =>
    `<b>${escaped(title)}</b><br>${escaped(text)}<br><small>${escaped(id)}</small>`;
  const before = ({ message, before }: Talk) => {
    const taken = message?.answered?.trim();
    const is_taken = ({ text }: Before) =>
      !!taken && text.trim().slice(0, SAME_START) === taken.slice(0, SAME_START);
    const taken_mark = '<b class="taken">The learning took this</b><br>';
    const shown = plain(message?.answers ?? '');
    const is_shown = ({ text }: Before) => shown.includes(plain(text).slice(0, SAME_START));
    const NAMES = {
      message: 'To the User',
      proposal: 'A proposal',
      chat: 'Nothing went to the User. The last text in the chat',
    };
    return [
      ...before.map(
        (one) =>
          `${is_taken(one) ? taken_mark : is_shown(one) ? '<b>The learning showed this too</b><br>' : ''}<small>${NAMES[one.what]}, ${one.seconds} s before:</small><br>${escaped(one.text)}`,
      ),
      ...(taken && !before.some(is_taken)
        ? [
            `${taken_mark}<small>${before.length ? 'Not a message to the User' : 'Not in the chat, for example the proposal of a review'}:</small><br>${escaped(taken)}`,
          ]
        : []),
    ].join('<hr>');
  };
  const quoted = ({ words, note, message }: LessonWords) =>
    `<q>${escaped(words)}</q>${message ? '' : '<br><b class="wrong">not found in the note</b>'}<br><small>${escaped(note)}</small>`;
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Check of the lessons</title><style>${PAGE_STYLE}</style>
<h1>Check of the lessons</h1>
<p>${checked.length} pieces of work, ${lessons.length} lessons and taste pages. My reading: <b>${counts.right} right, ${counts.wrong} wrong, ${lost} missed</b> (${losses.map(({ title, found }) => `${title}: ${found.length}`).join('. ')}). The lesson has only a part of the remark: ${in_part.length}. Out of date: ${out_of_date.length}${counts.not_read_yet ? `, ${counts.not_read_yet} not read yet` : ''}.</p>
<h2>1. Lessons from a short answer (${short.length})</h2>
${table(
  ['What the User got since their last answer', 'The exact answer', 'The lesson', 'My mark'],
  short.flatMap((one) =>
    one.said
      .filter(is_short_answer)
      .map((said) => [
        before(said),
        `<q>${escaped(said.words)}</q><br><small>The whole message:</small><br>${escaped(said.message?.text ?? '')}`,
        lesson(one),
        mark(one),
      ]),
  ),
)}
<h2>2. Clear remarks that became no lesson (${lost})</h2>
${losses
  .map(
    ({ title, found }) =>
      `<h3>${title} (${found.length})</h3>${table(
        [
          'What the User got since their last answer',
          'The exact words',
          'Why there is no lesson',
          'My mark',
        ],
        found.map((one) => [
          before(one.talk),
          `<q>${escaped(one.words)}</q><br><small>${escaped(one.work)}</small>`,
          escaped(one.why),
          mark(one),
        ]),
      )}`,
  )
  .join('\n')}
<h3>No loss, but the lesson has only a part of the remark (${in_part.length})</h3>
${table(
  ['The words that only the quotation has', 'The lesson', 'All words of the User', 'My mark'],
  in_part.map((one) => [
    `<q>${escaped(one.words)}</q>`,
    lesson(one),
    one.said.map(quoted).join('<br><br>'),
    mark(one),
  ]),
)}
<h2>3. Lessons that are out of date (${out_of_date.length})</h2>
${table(
  ['The lesson', 'What is old', 'How much', 'What still holds', 'Who gets it', 'My mark'],
  Object.entries(EXTENTS).flatMap(([extent, how_much]) =>
    out_of_date
      .filter(({ old }) => old.extent === extent)
      .map((one) => [
        lesson(one),
        escaped(one.old.what),
        how_much,
        escaped(one.old.holds ?? ''),
        who_gets(one.id),
        mark(one),
      ]),
  ),
)}
<h2>4. All lessons (${lessons.length})</h2>
${table(
  ['The lesson', 'The exact words', 'My mark'],
  lessons.map((one) => [
    lesson(one),
    one.said.map(quoted).join('<br><br>') || '<b class="wrong">no words of the User</b>',
    mark(one),
  ]),
)}
</html>
`;
  const open = ({ id }: { id: string }) => !mark_of.has(id);
  const to_mark = [
    ...lessons
      .filter(open)
      .map(({ id, title, text, said }) =>
        [
          `LESSON ${id}`,
          title,
          text,
          ...said.map(
            (one) =>
              `  "${one.words}"\n    before it: ${one.before.map(({ text }) => one_line(text)).join(' || ') || '-'}\n    taken: ${one_line(one.message?.answered ?? '-')}`,
          ),
        ].join('\n'),
      ),
    ...stopped
      .filter(open)
      .map(({ id, title, text, words, why, reason }) =>
        [
          `STOPPED ${id}`,
          title,
          text,
          ...words.map((one) => `  "${one_line(one)}"`),
          `  ${why}: ${reason ?? 'not kept'}`,
        ].join('\n'),
      ),
    ...words
      .filter(open)
      .map(({ id, words, why, work, talk }) =>
        [
          `WORDS ${id} (${work})`,
          why,
          `  ${one_line(words)}`,
          ...talk.before.map(({ what, text }) => `    ${what} before it: ${one_line(text)}`),
          `    taken: ${one_line(talk.message?.answered ?? '-')}`,
        ].join('\n'),
      ),
  ];
  const items = checked.map((one): RunItem => {
    const { work, note } = one;
    return {
      item: item_of(work),
      name: `${work.date} ${work.title}`,
      lessons: lessons.flatMap(({ id, title, text, said }) => {
        const words = said.filter((one) => one.note === note).map((one) => one.words);
        const mark = mark_of.get(id);
        return words.length ? [{ id, title, text, words, ...(mark ? { mark } : {}) }] : [];
      }),
      lost: losses.flatMap(({ found }) =>
        found.filter((one) => one.subject === work).map((one) => one.words),
      ),
      stopped: stopped_in(one),
    };
  });
  return { html, items, to_mark: `${to_mark.join('\n\n')}\n`, counts };
}
