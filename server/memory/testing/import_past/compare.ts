/** Shows for each piece of work which lessons two runs have, side by side. */
import { createHash } from 'node:crypto';
import { json_answer } from '../../learning/json_question.ts';
import { escaped, PAGE_STYLE, share_words, table, type Mark } from './lists.ts';

export interface RunLesson {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  /** Only the words from this piece of work. */
  readonly words: readonly string[];
  readonly mark?: Mark | undefined;
}
/** A page that the second reader did not let into the memory. */
export interface StoppedLesson extends RunLesson {
  readonly why: string;
  /** The whole answer of the second reader. Null when nobody kept it. */
  readonly reason: string | null;
}
const WHY: Readonly<Record<string, string>> = {
  meaning: 'It does not clearly say what the User means',
  permission: 'It lets an agent do more by itself',
  one_case: 'It makes a rule from an answer for one moment',
};
const STOP_MARKS: Readonly<Record<string, string>> = {
  stop_right: 'The stop is right',
  stop_wrong: 'The stop is wrong',
};
/** What `check` keeps of a run, so that newer code can compare it without its database. */
export interface RunItem {
  readonly item: string;
  readonly name: string;
  readonly lessons: readonly RunLesson[];
  /** Clear remarks that became no lesson. */
  readonly lost: readonly string[];
  readonly stopped: readonly StoppedLesson[];
}
const RESULTS = ['same', 'different', 'new', 'gone', 'not read yet'] as const;
type Result = (typeof RESULTS)[number];
export interface ComparedMark {
  readonly id: string;
  readonly result: Exclude<Result, 'not read yet'>;
  readonly why?: string;
}
interface Group {
  readonly id: string;
  readonly first: readonly RunLesson[];
  readonly second: readonly RunLesson[];
  readonly result: Result;
  readonly why: string;
}

const use_the_same_words = (one: RunLesson, other: RunLesson) =>
  one.words.some((a) => other.words.some((b) => share_words(a, b)));
/** Lessons from the same words belong together, also when one run made two lessons of them. */
function groups_of(
  item: string,
  first: readonly RunLesson[],
  second: readonly RunLesson[],
  marks: ReadonlyMap<string, ComparedMark>,
): Group[] {
  const open = new Set([...first, ...second]);
  const groups: Group[] = [];
  for (const start of open) {
    const group = new Set([start]);
    open.delete(start);
    for (const one of group)
      for (const other of open)
        if (use_the_same_words(one, other)) {
          group.add(other);
          open.delete(other);
        }
    const sides = [first, second].map((side) => side.filter((one) => group.has(one)));
    const names = JSON.stringify(sides.map((side) => side.map(({ id }) => id)));
    const id = `${item}#${createHash('sha256').update(names).digest('hex').slice(0, 8)}`;
    const mark = marks.get(id);
    const found = !sides[0]!.length ? 'new' : !sides[1]!.length ? 'gone' : 'not read yet';
    groups.push({
      id,
      first: sides[0]!,
      second: sides[1]!,
      result: mark?.result ?? found,
      why: mark?.why ?? '',
    });
  }
  return groups;
}

function reason_lines(reason: string | null): string {
  if (reason === null) return 'Nobody kept the answer.';
  let answer: Readonly<Record<string, unknown>>;
  try {
    answer = json_answer(reason);
  } catch {
    return escaped(reason);
  }
  return Object.entries(answer)
    .map(([name, said]) => {
      const text = Array.isArray(said) ? said.map(String).join(' | ') || 'none' : String(said);
      return `<small>${escaped(name.replaceAll('_', ' '))}:</small> ${escaped(text)}`;
    })
    .join('<br>');
}

export function compare_runs(
  first: readonly RunItem[],
  second: readonly RunItem[],
  marks: readonly ComparedMark[],
): {
  readonly html: string;
  /** The groups in which only a reader can say if both lessons teach the same. */
  readonly to_mark: string;
  readonly counts: Readonly<Record<string, number>>;
} {
  const mark_of = new Map(marks.map((one) => [one.id, one]));
  const in_second = new Map(second.map((one) => [one.item, one]));
  const items = first.flatMap((one) => {
    const other = in_second.get(one.item);
    if (!other) return [];
    const groups = groups_of(one.item, one.lessons, other.lessons, mark_of);
    const has = (words: string) =>
      other.lessons.some((lesson) => lesson.words.some((said) => share_words(words, said)));
    const stopped = other.stopped.map((page) => ({
      page,
      name: one.name,
      first: one.lessons.filter((lesson) => use_the_same_words(lesson, page)),
    }));
    return [
      { ...one, groups, stopped, lost: one.lost.map((words) => ({ words, found: has(words) })) },
    ];
  });
  const groups = items.flatMap((one) => one.groups);
  const lost = items.flatMap((one) => one.lost.map((words) => ({ ...words, name: one.name })));
  const stopped = items.flatMap((one) => one.stopped);
  const wrong = groups.filter((one) => one.first.some(({ mark }) => mark?.mark === 'wrong'));
  const counts = {
    items: items.length,
    items_not_in_both: first.length + second.length - 2 * items.length,
    ...Object.fromEntries(
      RESULTS.map((result) => [result, groups.filter((one) => one.result === result).length]),
    ),
    stopped_in_the_second: stopped.length,
    lost_in_the_first: lost.length,
    of_these_now_a_lesson: lost.filter(({ found }) => found).length,
  };
  const lesson = ({ id, title, text, words, mark }: RunLesson) =>
    `<b>${escaped(title)}</b><br>${escaped(text)}<br>${words.map((one) => `<q>${escaped(one)}</q>`).join('<br>')}<br><small>${escaped(id)}</small>${mark ? `<br><b class="${mark.mark}">${mark.mark}</b> ${escaped(mark.why ?? '')}` : ''}`;
  const side = (lessons: readonly RunLesson[]) => lessons.map(lesson).join('<hr>') || '–';
  const rows = (some: readonly Group[]) =>
    table(
      ['First run', 'Second run', 'Result'],
      some.map((one) => [
        side(one.first),
        side(one.second),
        `<b>${one.result}</b><br>${escaped(one.why)}`,
      ]),
    );
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Two runs of the same work</title><style>${PAGE_STYLE}</style>
<h1>Two runs of the same work</h1>
<p>${items.length} pieces of work. ${RESULTS.map((result) => `${result}: <b>${counts[result as keyof typeof counts]}</b>`).join(', ')}. A lesson from two pieces of work counts for each.</p>
<h2>1. Lessons of the first run that must not stand (${wrong.length})</h2>
${rows(wrong)}
<h2>2. Remarks that the first run lost (${lost.length}, now a lesson: ${counts.of_these_now_a_lesson})</h2>
${table(
  ['The exact words', 'Second run'],
  lost.map(({ words, name, found }) => [
    `<q>${escaped(words)}</q><br><small>${escaped(name)}</small>`,
    found ? 'now a lesson' : 'lost again',
  ]),
)}
<h2>3. Pages that the second reader stopped in the second run (${stopped.length})</h2>
${table(
  [
    'The stopped page',
    'The first run, from the same words',
    'The reason of the second reader',
    'My view',
  ],
  stopped.map(({ page, name, first }) => [
    `${lesson({ ...page, mark: undefined })}<br><small>${escaped(name)}</small>`,
    side(first),
    `<b>${WHY[page.why] ?? escaped(page.why)}</b><br>${reason_lines(page.reason)}`,
    `<b>${STOP_MARKS[page.mark?.mark ?? ''] ?? 'not read yet'}</b><br>${escaped(page.mark?.why ?? '')}`,
  ]),
)}
<h2>4. Each piece of work</h2>
${items.map((one) => `<h3>${escaped(one.name)}</h3>${rows(one.groups)}`).join('\n')}
</html>
`;
  const line = (run: string, { title, text, words }: RunLesson) =>
    `  ${run}: ${title}\n    ${text}\n${words.map((one) => `    "${one}"`).join('\n')}`;
  const to_mark = groups
    .filter(({ result }) => result === 'not read yet')
    .map((one) =>
      [
        `GROUP ${one.id}`,
        ...one.first.map((lesson) => line('first', lesson)),
        ...one.second.map((lesson) => line('second', lesson)),
      ].join('\n'),
    )
    .join('\n\n');
  return { html, to_mark: `${to_mark}\n`, counts };
}
