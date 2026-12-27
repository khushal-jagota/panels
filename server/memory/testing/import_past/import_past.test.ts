import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { acts_without_a_yes } from '../../../agent_access/index.ts';
import { modes_of } from '../../../agent_access/modes.ts';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import { createDatabase, type Database } from '../../../core/database/index.ts';
import { INVENTED_MANAGER } from '../../learning/testing/invented_work.ts';
import { LearningQueue } from '../../learning/queue.ts';
import { read_day_work, read_ticket_work } from '../../learning/records.ts';
import { ask_again, type AskedAgain } from './ask_again.ts';
import { check_words, words_report } from './check_words.ts';
import { compare_runs, type RunItem } from './compare.ts';
import {
  INVENTED_KEY,
  LONG_PROPOSAL,
  make_invented_home,
  PASTED_MAIL,
  type InventedHome,
} from './invented_home.ts';
import { three_lists } from './lists.ts';
import { fault_of } from '../../learning/second_reader.ts';
import { who_wrote } from '../../learning/who_wrote.ts';
import { decided_text, filings_in } from './old_records.ts';
import { past_work, type PastWork } from './past_work.ts';
import { without_secrets } from './secrets.ts';

let folder: string;
let home: InventedHome;
let copy: Database;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'import-past-'));
  home = make_invented_home(folder);
  execFileSync(process.execPath, [
    join(import.meta.dirname, 'make_copy.ts'),
    home.database,
    home.files,
    join(folder, 'copy'),
  ]);
  copy = createDatabase(join(folder, 'copy/planner.db'));
}, 60_000);
afterAll(() => {
  copy.close();
  rmSync(folder, { recursive: true, force: true });
});

test('only words with a known writer count, each refusal has its own text, and no key stays', () => {
  const work = copy.read((sql) => read_ticket_work(sql, home.old_ticket, 'UTC'));
  expect(work.said.map(({ text, answers }) => [text, answers?.shown ?? null])).toEqual([
    ['Make the alert short. I read it in the garden, with gloves on.', null],
    [
      'Too vague. Say what I must do, in five words.',
      'The alert says: A potential frost event may occur.',
    ],
    [
      'Good. The key for the weather service is [a key was here]',
      'The alert says: Frost tonight. Cover the beans.',
    ],
  ]);
  expect(work.proposals.map(({ text }) => text)).toContain(
    'The alert says: Frost tonight. Cover the beans.',
  );
  expect(work.said[1]!.stage).toMatchObject({ version: null });
  expect(
    readFileSync(
      join(folder, 'copy/files/tickets', home.new_ticket, 'artifacts/list.html'),
      'utf8',
    ),
  ).toBe('<h1>Beds</h1><p>[a key was here]</p>');
  expect(readFileSync(join(folder, 'copy/planner.db')).includes(INVENTED_KEY)).toBe(false);
});
test('an old day does not name the model that the Manager has today', () => {
  const work = copy.read((sql) => read_day_work(sql, INVENTED_MANAGER.id, '2026-08-21', 'UTC'));
  expect(work.said.map(({ model }) => model)).toEqual(['unknown']);
});
test('the list has the oldest words first, and nothing of a deleted Manager', () => {
  const list = copy.read((sql) => past_work(sql, 'UTC'));
  expect(list.map(({ kind, title, date, messages }) => [kind, title, date, messages])).toEqual([
    ['ticket', 'Frost alert', '2026-08-20', 3],
    ['day', 'Manager Garden app, 2026-08-21', '2026-08-21', 1],
    ['ticket', 'Watering list', '2026-11-20', 2],
    ['ticket', 'Seed order', '2026-11-21', 1],
    ['ticket', 'Shed door', '2026-11-22', 1],
    ['ticket', 'Bed names', '2026-11-23', 1],
    ['ticket', 'Rain icon', '2026-11-24', 1],
    ['ticket', 'Snow color', '2026-11-25', 1],
    ['ticket', 'Wind text', '2026-11-26', 1],
    ['ticket', 'Frost help', '2026-11-27', 1],
    ['ticket', 'Sun page', '2026-11-28', 1],
    ['ticket', 'Hail page', '2026-11-29', 1],
  ]);
});

test('the check shows each word that did not count, also after a try that failed', async () => {
  const work = copy
    .read((sql) => past_work(sql, 'UTC'))
    .find(({ subject_id }) => subject_id === home.pasted_ticket)!;
  const asked = await pieces_in(work);
  const writers = (by: string) => ({
    piece: '',
    kind: 'writers' as const,
    answer: JSON.stringify({
      pieces: [
        { from: 1, to: 2, by: 'person' },
        { from: 3, to: asked, by },
      ],
    }),
  });
  const liked = ['I hate it when a shop hides the price until the end.', 'Use dark green.'];
  const reading = {
    piece: '',
    kind: 'reading' as const,
    answer: JSON.stringify({
      note: { liked: liked.map((words) => ({ words })), disliked: [], problems: [] },
      slowed: [],
    }),
  };
  const kept = [writers('other'), writers('other'), writers('other'), writers('unsure'), reading];
  const checked = await check_words(copy, work, kept, 'UTC');
  const { counts, text } = words_report([checked]);
  expect(counts).toMatchObject({ not_known: 0, views: 1, messages_with_unsure: 1, not_exact: 1 });
  expect(text).toContain(PASTED_MAIL.slice(0, 40));
  expect(text).toContain('Use dark green.');
  expect(text).toContain('No view:\n> Show the price of each bag.');
  const cut_off = words_report([await check_words(copy, work, kept.slice(0, 2), 'UTC')]);
  expect(cut_off.counts.not_known).toBe(1);
});
test('each filed proposal is one event at its place, with its text only if a step shows it', () => {
  const filed = (title: string) =>
    copy.read((sql) =>
      sql
        .all<{ kind: string; payload: string }>(
          `SELECT e.kind,e.payload FROM conversation_events e JOIN ticket_conversations c USING(conversation_id)
           JOIN tickets t ON t.id=c.ticket_id WHERE t.title=? ORDER BY e.sequence`,
          [title],
        )
        .map(({ kind, payload }) => {
          const { field_label, text } = JSON.parse(payload) as Record<string, unknown>;
          return kind === 'proposal_filed' ? [field_label, text] : kind;
        }),
    );
  expect(filed('Frost help')).toEqual([
    'message_to_owner',
    'tool_call_started',
    'tool_call_finished',
    ['Implementation', LONG_PROPOSAL],
    'agent_message',
    'prompt',
  ]);
  // Panels wrote the first event itself, so a later step without one filed nothing.
  expect(filed('Sun page')).toEqual([['Implementation', 'The sun is yellow.'], 'prompt']);
  expect(filed('Hail page')).toEqual([['Implementation', undefined], 'prompt']);
  // The refused text and the next one are in two rounds, and each label names its own.
  expect(filed('Frost alert').filter((one) => typeof one !== 'string')).toEqual([
    ['Implementation', 'The alert says: A potential frost event may occur.'],
    ['Implementation 2', 'The alert says: Frost tonight. Cover the beans.'],
  ]);
});
test('no agent program of the copy can act without a yes', () => {
  const free = copy.read((sql) =>
    BUILT_IN_DRIVERS.filter(
      ({ driver_kind }) => modes_of(driver_kind).length && acts_without_a_yes(sql, driver_kind),
    ),
  );
  expect(free).toEqual([]);
});
test('a list shows the real question before a short answer, and why words became no lesson', () => {
  const work = copy
    .read((sql) => past_work(sql, 'UTC'))
    .find(({ title }) => title === 'Rain icon')!;
  const note = 'sources/notes/2026-11-24-rain';
  const words = 'The blue one, always.';
  copy.write((tx) => {
    tx.run(
      `INSERT INTO learning_work(kind,subject_id,moment,state,note,next_try_at,created_at,updated_at)
       VALUES(?,?,?,'done',?,0,0,0)`,
      [work.kind, work.subject_id, work.moment, note],
    );
    const { said } = read_ticket_work(tx, work.subject_id, 'UTC');
    tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
      note,
      JSON.stringify(
        said.map(({ text, at, answers }) => ({
          text,
          at,
          answers: answers!.text,
          answered: answers!.shown,
        })),
      ),
    ]);
  });
  const pages = join(folder, 'copy/memory/pages');
  const lesson = join(pages, 'taste/rain.md');
  mkdirSync(dirname(lesson), { recursive: true });
  writeFileSync(
    lesson,
    `---\ntype: taste\ntitle: Rain is a blue drop\n---\n\nUse a blue drop.\n\n<!-- timeline -->\n\n- **2026-11-24** | [[${note}]] (model x) — "${words}" [Source: User, message, 2026-11-24]\n`,
  );
  const checked = {
    work,
    note,
    messages: [{ at: 0, text: '' }],
    found: {
      said: [
        [
          { text: words, by: 'person' as const },
          { text: 'I hate gray.', by: 'person' as const },
          { text: 'Make it big.', by: 'person' as const },
          { text: 'Perhaps mine.', by: 'unsure' as const },
        ],
      ],
      views: [words, 'Make it big.'],
      not_exact: [],
    },
    stopped: [
      { title: '', text: '', said: [{ words: 'I hate gray.', answered: null }], stopped_at: 0 },
    ],
  };
  const first = three_lists(copy, join(folder, 'copy'), [checked], []);
  expect(first.html).toContain('1. A gray cloud. 2. A blue drop.');
  expect(first.html).toMatch(/The learning took this<\/b><br><small>To the User, 120 s before:/);
  expect(first.counts).toMatchObject({ lessons_from_a_short_answer: 1, not_read_yet: 5 });
  const ids = [...first.to_mark.matchAll(/^(?:LESSON|STOPPED|WORDS) (\S+)/gm)].map(
    (one) => one[1]!,
  );
  const MARKS = ['right', 'stop_right', 'missed', 'missed_proposal', 'reason_lost'] as const;
  const marks = ids.map((id, index) => ({
    id,
    mark: MARKS[index]!,
    ...(index
      ? {}
      : { only_quoted: 'always', out_of_date: { what: 'the kickoff', extent: 'part' } as const }),
  }));
  const { kind, subject_id, moment } = work;
  const piece = `${kind} ${subject_id} ${moment}`;
  const { html, counts, items } = three_lists(copy, join(folder, 'copy'), [checked], marks, [
    { piece, title: '', text: '', answer: '{"same":"no"}' },
    { piece, title: 'Another page', text: '', answer: '{"same":"yes"}' },
  ]);
  expect(counts).toMatchObject({
    right: 1,
    wrong: 0,
    lost: 3,
    only_a_part: 1,
    out_of_date: 1,
    out_of_date_part: 1,
    out_of_date_whole: 0,
    stop_right: 1,
    missed: 1,
    missed_proposal: 1,
    reason_lost: 1,
    not_read_yet: 0,
  });
  for (const why of ['stopped by the second reader', 'no lesson written', 'unsure who wrote it'])
    expect(html).toContain(why);
  expect(items).toMatchObject([
    { lessons: [{ title: 'Rain is a blue drop', words: [words], mark: { mark: 'right' } }] },
  ]);
  expect(items[0]!.lost).toHaveLength(3);
  expect(items[0]!.stopped).toMatchObject([
    { why: 'meaning', reason: '{"same":"no"}', mark: { mark: 'stop_right' } },
  ]);
});
test('two runs: the same words belong together, and the rest is new, gone or lost again', () => {
  const lesson = (id: string, ...words: string[]) => ({ id, title: id, text: '', words });
  const item = { item: 'ticket t 1', name: 'Rain' };
  const first: RunItem[] = [
    {
      ...item,
      lessons: [lesson('blue', 'The blue one, always.'), lesson('big', 'Make it big.')],
      lost: ['I hate gray.', 'No sound.'],
      stopped: [],
    },
  ];
  const second: RunItem[] = [
    {
      ...item,
      lessons: [
        lesson('drop', 'The blue one'),
        lesson('always', 'The blue one, always.'),
        lesson('gray', 'I hate gray.'),
      ],
      lost: [],
      stopped: [
        {
          ...lesson('alone', 'Make it big.'),
          why: 'permission',
          reason: '{"lets":"build alone","fault_1":["Build it alone"],"fault_2":[]}',
          mark: { id: 'alone', mark: 'stop_wrong', why: 'It is about size.' },
        },
      ],
    },
  ];
  const { counts, to_mark, html } = compare_runs(first, second, []);
  for (const shown of ['lets an agent do more', 'Build it alone', 'stop is wrong', 'about size'])
    expect(html).toContain(shown);
  expect(counts).toMatchObject({
    'not read yet': 1,
    new: 1,
    gone: 1,
    lost_in_the_first: 2,
    of_these_now_a_lesson: 1,
  });
  const id = /^GROUP (.+)$/m.exec(to_mark)![1]!;
  const read = compare_runs(first, second, [{ id, result: 'different', why: 'Wider.' }]);
  expect(read.counts).toMatchObject({ 'not read yet': 0, different: 1 });
  expect(read.html).toContain('Wider.');
});
test('a page goes to the second reader again with its words and messages, and nothing is paid twice', async () => {
  const work = { kind: 'ticket', subject_id: 'swing', moment: '1' } as const;
  const messages = [
    { text: 'Yes.', at: 1, answers: 'The Worker asked about the gate.', answered: null },
    {
      text: 'Yes. Paint the swing red.',
      at: 2,
      answers: 'It asked about the swing.',
      answered: null,
    },
  ];
  new LearningQueue(copy).file(work, 1, 'sources/notes/swing', messages);
  const page = { title: 'Red swing', text: 'Paint the swing red.' };
  const [message] = new LearningQueue(copy).own_words('sources/notes/swing').slice(1);
  let question = '';
  await fault_of({ ...page, quoted: [{ words: 'Yes.', message: message! }] }, async (text) => {
    question = text;
    return '{"same":"no"}';
  });

  const without_mark = (text: string) => text.replace(/\b[0-9a-f]{16}\b/g, '');
  const asked: AskedAgain[] = [];
  const questions: string[] = [];
  const again = (times: number, goes_on = true) =>
    ask_again({
      database: copy,
      questions: [{ piece: 'swing', ...page, answer: '', question }],
      times,
      asked,
      ask: async (text) => {
        questions.push(without_mark(text));
        return '{"same":"yes","fault_1":[],"fault_2":[]}';
      },
      keep: async (result) => {
        asked.push(result);
        return goes_on;
      },
    });
  await again(3, false);
  expect(asked).toMatchObject([{ ...page, time: 1, fault: null }]);
  expect(questions[0]).toBe(without_mark(question));
  await again(2);
  expect(asked.map(({ time }) => time)).toEqual([1, 2]);
  expect(questions).toHaveLength(4);
});

test('the tokens and the answer of Codex are written down, and its output goes on unchanged', () => {
  const place = mkdtempSync(join(folder, 'codex-'));
  const [program, log, answers, piece] = ['codex', 'log', 'answers', 'piece'].map((name) =>
    join(place, name),
  ) as [string, string, string, string];
  const lines = [
    { type: 'item.completed', item: { type: 'agent_message', text: 'Mine.' } },
    {
      type: 'turn.completed',
      usage: { input_tokens: 90, cached_input_tokens: 60, output_tokens: 7 },
    },
  ].map((one) => JSON.stringify(one));
  writeFileSync(program, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${lines.join("' '")}'\n`);
  chmodSync(program, 0o700);
  writeFileSync(piece, 'ticket t 1');
  const ask = (input: string) =>
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, 'logged_agent.mjs'), 'exec', '-m', 'small', '-'],
      {
        input,
        encoding: 'utf8',
        env: {
          ...process.env,
          IMPORT_AGENT: 'codex',
          IMPORT_PROGRAM: program,
          IMPORT_LOG: log,
          IMPORT_ANSWERS: answers,
          IMPORT_PIECE: piece,
        },
      },
    );
  const out = ask('A person wrote the messages below');
  expect(out).toBe(`${lines.join('\n')}\n`);
  expect(JSON.parse(readFileSync(log, 'utf8'))).toMatchObject({
    kind: 'writers',
    model: 'small',
    dollars: null,
    input: 30,
    from_cache: 60,
    output: 7,
    failed: false,
  });
  expect(JSON.parse(readFileSync(answers, 'utf8'))).toEqual({
    piece: 'ticket t 1',
    kind: 'writers',
    answer: 'Mine.',
  });
  const question =
    'An agent wrote a page about\n\n## The page\nTitle: "A \\"b\\""\nText: "One."\nEND 1';
  ask(question);
  expect(JSON.parse(readFileSync(join(place, 'second-reader.jsonl'), 'utf8'))).toEqual({
    piece: 'ticket t 1',
    title: 'A "b"',
    text: 'One.',
    answer: 'Mine.',
    question,
  });
});
/** The number of pieces, from the question for the model. */
async function pieces_in(work: PastWork): Promise<number> {
  const { said } = copy.read((sql) => read_ticket_work(sql, work.subject_id, 'UTC'));
  let count = 0;
  await who_wrote(said, (question) => {
    count = Math.max(
      ...[...question.matchAll(/^\[[0-9a-f]+ (\d+)\]/gm)].map((one) => Number(one[1])),
    );
    return Promise.reject(new Error('Only the question'));
  }).catch(() => {});
  return count;
}

const text_of = (command: string, failed = false) =>
  decided_text(filings_in([{ at: 1, title: '', detail: JSON.stringify({ command }), failed }]), {
    field: 'plan',
    after: 0,
    at: 2,
  });
test.each([
  ['a whole text', "panels ticket propose <<'E'\nWhole.\nE", 'Whole.'],
  ['a text that the shell changes', 'panels ticket propose <<E\nIt is $(date).\nE', null],
  ['a text of another stage', "panels ticket propose --stage needs_brief <<'E'\nNo.\nE", null],
  [
    'a file that a program changed',
    "cat > p.md <<'E'\nOld.\nE\nsed -i s/Old/New/ p.md\npanels ticket propose --body-file p.md",
    null,
  ],
  [
    'a file from parts',
    "{ cat a; cat <<'E'\nPart.\nE\n} > p.md; panels ticket propose < p.md",
    null,
  ],
  ['a program', "python3 - <<'E' | panels ticket propose\nprint('x')\nE", null],
])('a refused text counts only when the step shows all of it: %s', (_, command, expected) => {
  expect(text_of(command)).toBe(expected);
  expect(text_of(command, true)).toBeNull();
});

test('a refused text does not count when a later filing can be hidden', () => {
  const step = (at: number, command: string) => ({
    at,
    title: '',
    detail: JSON.stringify({ command }),
    failed: false,
  });
  const work = [2, 3, 4, 5].map((at) => step(at, 'npm test'));
  const whole = "panels ticket propose <<'E'\nWhole.\nE";
  const file = "cat > p.md <<'E'\nWhole.\nE";
  const decided = (steps: ReturnType<typeof step>[]) =>
    decided_text(filings_in(steps), { field: 'plan', after: 0, at: 9 });
  expect(decided([step(1, whole), ...work.slice(1)])).toBe('Whole.');
  expect(decided([step(1, whole), ...work])).toBeNull();
  const from_file = step(6, 'panels ticket propose --body-file p.md');
  expect(decided([step(1, file), ...work.slice(2), from_file])).toBe('Whole.');
  expect(decided([step(1, file), ...work, from_file])).toBeNull();
});

test('keys and passwords go away, and names, commits and pictures stay', () => {
  const picture = `data:image/png;base64,${'aB3/x9+Q'.repeat(60)}`;
  const kept = `Commit 9f37b815aa01c2d3e4f5a6b7c8d9e0f1a2b3c4d5, t_9cv235qv, claude-opus-5-6. ${picture}`;
  expect(without_secrets(kept)).toEqual({ text: kept, found: 0 });
  for (const secret of [
    'password: hunter2222',
    'sign in with password Vq7tRm2LpX9w',
    'postgres://me:pa55word@host/db',
    'the token a1B2c3D4e5F6g7H8i9',
    'here is the key WEATHER_API_KEY=wk_qRstUVwx-abCdEfGhIj',
    'http://localhost:1455/callback?code=abcdefghijklmnop&scope=email',
  ])
    expect(without_secrets(secret).found, secret).toBe(1);
});
