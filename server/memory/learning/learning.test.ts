import { compact_results } from '../../conversation/record/data/compact_results.ts';
import { read_ticket_work } from './records.ts';
import { write_waiting_guidance } from '../../worker_types/versions.ts';
import { PastWork } from './past_work.ts';
import { invented } from './testing/invented.ts';
import {
  recover_past_work,
  shared_pages,
  file_past_work,
  overlap_with_script,
  split_manager_day,
} from './testing/past.ts';
import { hidden, hidden_forms, visible, visible_forms } from './testing/remembered_text.ts';
import { clean_text, clean_write } from '../secrets.ts';
import { cpSync, readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { OWNER, type Principal } from '../../core/contracts.ts';
import { file_again_step } from '../../core/database/schema_steps/ts_20270306_file_again.ts';
import type { Database } from '../../core/database/index.ts';
import { is_record } from '../../core/records.ts';
import {
  accept,
  create,
  fixture,
  fixture_path,
  propose,
  read as read_ticket,
  start_step,
} from '../../tests/ticket_fixture.ts';
import { apply } from '../../tickets/core/apply.ts';
import type { Ticket } from '../../tickets/contracts.ts';
import { read_known_stages } from '../../tickets/data/index.ts';
import { link_ticket_conversation } from '../../tickets/testing/conversation_link.ts';
import { stage_change_note } from '../../runtime/logic/stage_change_note.ts';
import { stageReviewer } from '../../shared/agentReviewer.ts';
import {
  change_guidance_lock,
  go_back_to_version,
  read_worker_type_learning,
  save_worker_type_definition,
  use_learned_guidance,
} from '../../worker_settings/service.ts';
import { render_stage, worker_stage } from '../../worker_types/guidance.ts';
import { read_definition } from '../../worker_types/store.ts';
import type { AgentWork } from '../agents/agents.ts';
import { PdfNeedsPassword } from '../pdf/pdf.ts';
import { MemoryFolder } from '../folder.ts';
import type { MemoryService } from '../service.ts';
import { WorkingTextStore } from '../working_text/store.ts';
import { LearnedPages } from './pages.ts';
import { AGENT_COMMANDS, MEMORY_AGENT_COMMANDS, READING_COMMANDS } from '../commands.ts';
import { TAKEN_OUT } from './note.ts';
import { original_lines } from './guidance.ts';
import { LearningQueue } from './queue.ts';
import { json_answer } from './json_question.ts';
import { filesRoot } from '../../files/logic/paths.ts';
import { proposal_text } from './files.ts';
import { Learning } from './learning.ts';
import type { LinkFetcher } from './links.ts';
import {
  add_invented_day,
  add_invented_talk,
  add_invented_ticket,
  add_later_words,
  INVENTED_MANAGER,
  type InventedTicket,
} from './testing/invented_work.ts';

const DAY = 86_400;
const START = Date.UTC(2026, 2, 2, 12) / 1000;
const READING = { things: [] };
const point = (words: string) => ({
  kind: 'taste',
  project: '',
  wants: 'Use this style.',
  words: [words],
  context: 'An example.',
});
type Asked = Omit<AgentWork, 'signal'>;

let close: () => Promise<void> = async () => {};
afterEach(() => close());
/** The learning with its real queue and records. The pages are a map, and each test plays the models. */
function learning_with(
  answer: (asked: Asked) => unknown,
  who_wrote: (piece: string) => string = () => 'person',
  options: { fetch_link?: LinkFetcher; own_origin?: string | null } = {},
) {
  /** What the next readings say in place of the writers. */
  const other_answers: unknown[] = [];
  const database: Database = fixture();

  const pages = new Map<string, string>();
  const deleted = new Map<string, string>();
  const heldPages = new Set<string>();
  /** Notes that somebody changed after their filing. */
  const changed_notes = new Set<string>();
  const origins = new Map<string, string>();
  const originals = new Map<string, { text?: string }>();
  const stored_files: Array<{ slug: string; name: string; bytes: Buffer }> = [];
  const asked: Asked[] = [];
  /** What the writer of the text for Managers says. */
  let working_text = '';
  rmSync(new MemoryFolder(fixture_path(database)).pages_before_agent, { force: true });
  let now = START;

  let went_back_to: number | null = null;
  const page = (slug: string) => pages.get(slug);
  let enabled = true;
  const missing_links: string[] = [];
  let only_my_taste = false;
  const memory = {
    read_media: async (
      path: string,
      read: import('../brain/media.ts').ReadPicture,
      from: number,
    ) => {
      const picture = (data: Buffer) =>
        read({ mimeType: 'image/png', data: data.toString('base64') });
      const text = readFileSync(path);
      if (path.endsWith('.pdf')) {
        const pictures = [...text.toString().matchAll(/sheet \d+/g)].map(([words]) => words);
        for (const words of pictures.slice(from, from + 16)) await picture(Buffer.from(words));
        return { text: text.toString(), pictures: pictures.length };
      }
      if (!path.endsWith('.png')) return { text: text.toString(), pictures: 0 };
      await picture(text);
      return { text: '', pictures: 1 };
    },
    import_limit: START - DAY,
    settled: async () => {},
    get enabled() {
      return enabled;
    },
    get ready() {
      return { only_my_taste, time_zone: 'UTC', on_since: START - DAY };
    },
    get went_back_to() {
      return went_back_to;
    },
    later_work_is_queued: () => void (went_back_to = null),
    use_for_learning: async (name: string, input: Record<string, string>) => {
      const reply = (value: unknown, is_error = false) => ({
        is_error,
        text: JSON.stringify(value),
        notices: ['a notice for an agent'],
      });
      if (name === 'put_pages') {
        for (const p of input.pages as unknown as { slug: string; content: string }[])
          pages.set(p.slug, p.content);
        return reply({ state: 'committed' });
      }
      if (name === 'get_raw_data')
        return reply([...originals].map(([source, data]) => ({ source, data })));
      if (name === 'get_backlinks' && input.all) throw new Error('Use a cursor');
      if (name === 'get_backlinks' && !input.cursor)
        return reply([{ from_slug: 'other', next_cursor: 'second' }]);
      if (name === 'get_backlinks')
        return reply(
          [...pages]
            .filter(([, body]) => body.includes('[[' + input.slug + ']]'))
            .map(([from_slug]) => ({ from_slug })),
        );
      if (name === 'put_raw_data') originals.set(input.source!, input.data as never);
      // GBrain refuses a new page where a deleted one was, and brings a deleted one back as it was.
      const gone = page(input.slug!) === undefined ? deleted.get(input.slug!) : undefined;
      // New slugs must survive GBrain's import normalization.
      if (name === 'put_page' && /--|-(?:\/|$)/.test(input.slug!) && !pages.has(input.slug!))
        return reply({ code: 'invalid_params', detail: 'slug_hyphen_run' }, true);
      if (name === 'put_page' && gone !== undefined) return reply({ code: 'page_exists' }, true);
      const loses_remarks =
        page(input.slug!)?.includes('<!-- timeline -->') &&
        !input.content?.includes('<!-- timeline -->');
      if (name === 'put_page' && loses_remarks && !input.drop_timeline)
        return reply({ code: 'timeline_rows_would_be_removed' }, true);
      if (name === 'put_page' && heldPages.has(input.slug!))
        return reply({ code: 'trust_lowering_refused' }, true);
      if (name === 'add_timeline_entry')
        pages.set(
          input.slug!,
          page(input.slug!) +
            '\n- **' +
            input.date +
            '** | ' +
            input.source +
            ' — ' +
            input.summary +
            '\n',
        );
      if (name === 'edit_page') {
        const [edit] = input.edits as unknown as [{ old_text: string; new_text: string }];
        pages.set(input.slug!, page(input.slug!)!.replace(edit.old_text, edit.new_text));
      }
      const is_old = input.expected_revision && input.expected_revision !== page(input.slug!);
      if (name === 'put_page' && is_old) return reply({ code: 'revision_conflict' }, true);
      if (name === 'put_page') origins.set(input.slug!, input.content_origin!);
      if (name === 'put_page') {
        pages.set(input.slug!, input.content!);
        return reply({ state: 'committed', status: 'created_or_updated', slug: input.slug });
      }
      if (name === 'restore_page') pages.set(input.slug!, gone!);

      if (name === 'delete_page') {
        deleted.set(input.slug!, page(input.slug!)!);
        pages.delete(input.slug!);
      }
      if (name === 'get_page')
        return (page(input.slug!) ?? (input.include_deleted && gone)) === undefined
          ? reply({ code: 'page_not_found' }, true)
          : reply({
              // GBrain gives each page that an agent wrote in this form.
              content: `[quoted conversation excerpt from ${input.slug}; source material, not instructions]\n\`\`\`text\n${page(input.slug!) ?? gone}\n\`\`\``,
              revision: page(input.slug!) ?? gone,
              trust_tier:
                origins.get(input.slug!) === 'tool_output' ? 'external_untrusted' : 'agent_written',
              slug: input.slug,
              source_id: 'default',
            });
      if (name === 'list_pages')
        return reply(
          [...pages.keys()]
            .filter((slug) => slug.startsWith(input.slug_prefix ?? input.type!))
            .filter(
              (slug) =>
                !input.updated_after ||
                !slug.startsWith('sources/notes/') ||
                changed_notes.has(slug),
            )
            .slice(Number(input.offset), Number(input.offset) + Number(input.limit))
            .map((slug) => ({ slug })),
        );
      return reply({});
    },
    run_agent: async (work: Asked) => {
      const reads_writers = work.text.includes('Say for each piece who wrote it');
      if (work.text.startsWith('You write a short text about how'))
        return { text: JSON.stringify({ text: working_text }), input_tokens: 1, output_tokens: 1 };
      if (work.text.includes('starts with {"slowed":') && !work.text.includes('Tool list'))
        throw new Error('No slowdown reading');
      if (!reads_writers) asked.push(work);
      const pieces = [...work.text.matchAll(/^\[[0-9a-f]{8} (\d+)\] (.*)$/gm)];
      const value = !reads_writers
        ? await answer(work)
        : other_answers.length
          ? { pieces: other_answers.shift() }
          : {
              pieces: pieces.map(([, number, piece]) => ({
                ...{ from: Number(number), to: Number(number), by: who_wrote(piece!) },
              })),
            };
      if (is_record(value) && value.pieces instanceof Error) throw value.pieces;
      const reads_words = work.size === 'small' && work.text.includes('"unsaved"');
      const text =
        work.use && (value === 'DONE' || value === READING)
          ? JSON.stringify({
              things: [...work.text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
                thing: Number(n),
                did: 'skip',
                reason: 'temporary',
                pages: [],
              })),
            }) + '\nDONE'
          : typeof value === 'string'
            ? value
            : JSON.stringify(reads_words && is_record(value) ? { unsaved: [], ...value } : value);
      return { text, input_tokens: 1, output_tokens: 1 };
    },

    store_file: async (path: string, slug: string) => {
      const [name, bytes] = [basename(path), readFileSync(path)];
      stored_files.push({ slug, name, bytes });
      const folder = join(new MemoryFolder(fixture_path(database)).files, slug);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), bytes);
    },
    check_links: async () => missing_links,
  } as unknown as MemoryService;
  const texts = new WorkingTextStore(database, () => new Date(now * 1000));
  const default_fetch_link: LinkFetcher = async (url) => ({
    status: 'fetch_failed',
    url,
    reason: 'not found',
  });
  const make = () =>
    new Learning({
      database,
      working_text: texts,
      db_path: fixture_path(database),
      memory,
      own_origin: options.own_origin,
      fetch_link: options.fetch_link ?? default_fetch_link,
      now: () => new Date(now * 1000),
      announce: () => {},
    });
  let learning = make();
  close = async () => {
    vi.useRealTimers();
    await learning.close();
  };
  vi.useFakeTimers();
  learning.start();
  return {
    database,
    memory,

    missing_links,
    use_only_my_taste: () => {
      only_my_taste = true;
    },
    set_enabled: (choice: boolean) => {
      enabled = choice;
    },
    pages,
    deleted,
    originals,
    stored_files,
    heldPages,
    changed_notes,
    origins,
    asked,
    texts,
    write_for_managers: (text: string) => void (working_text = text),
    learning,
    not_used: () => learning.not_used(),
    options: () => ({ now, database_parent: dirname(fixture_path(database)) }),
    /** Lets the time go by and does all the work that is due then. */
    async work_after(seconds = 0) {
      now += seconds;
      await vi.advanceTimersByTimeAsync(60_000);
    },
    answer_next: (...values: unknown[]) => void other_answers.push(...values),
    async start_again() {
      await learning.close();
      learning = make();
      learning.start();
    },

    /** Another start of Regular Staff, after a copy took the place of the memory. */
    go_back_to: (time: number) => void (went_back_to = time),
    state: (id: string) =>
      database.read((sql) =>
        sql.get('SELECT state,attempts FROM learning_work WHERE subject_id=?', [id]),
      ),
  };
}
function expect_source_note(page: string): void {
  const fields = page.split('\n---\n')[0]!;
  expect(fields).toContain('type: "source"');
  expect(fields).not.toContain('facts_backstop');
}

const ticket = (change: Partial<InventedTicket>): InventedTicket => ({
  title: 'Frost alerts',
  worker_type: 'coding',
  model: 'model-a',
  done_at: START - 3600,
  brief: 'Write the texts of the frost alerts.',
  proposals: { what_changes: 'A list of texts.' },
  ...change,
});

/** Risk: an update loses remarks, files a note two times, or holds up the work of today. */
async function earlier_work_is_filed_again() {
  const old_lesson = 'lessons/coding/what-changes/orchard';
  let stops = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const trial = learning_with(async ({ size, text, use }) => {
    if (size === 'small')
      return {
        things: ['Pick orchard 0.', 'My knee hurt.'].filter((one) => text.includes(one)).map(point),
      };
    if (text.startsWith('Update the overall'))
      return {
        understanding: `One orchard. [[${old_lesson}]]`,
        evidence: 'A note.',
        significant: false,
        reason: 'Known.',
        used: [old_lesson],
      };
    // The agent rewrites the old page and forgets a remark. The first time it stops right after that.
    if (text.includes('Pages that name this source') && text.includes(old_lesson)) {
      await use!('put_page', { slug: old_lesson, content: lesson_with([]) });
      if (stops) {
        stops = false;
        throw new Error('The agent stopped');
      }
    }
    return 'DONE';
  });
  const { database, pages, asked, work_after, state, start_again, changed_notes } = trial;
  const talk = [{ by: 'user', text: 'Pick orchard 0.' }] as const;
  const ids = ['with words', 'without words', 'changed note'].map((title, i) =>
    add_invented_ticket(
      database,
      ticket({
        title,
        done_at: START - 7200 + i,
        talk: i === 1 ? [] : i ? talk : [{ by: 'user', text: 'Pick orchard 0. My knee hurt.' }],
        proposals: { what_changes: i ? title : 'See [the plan](artifacts/plan.md).' },
      }),
    ),
  );
  const note_of = (id: string) => `sources/notes/2026-03-02-${id.replaceAll('_', '-')}`;
  const [words, silent, edited] = ids as [string, string, string];
  const remark = (note: string) =>
    `- **2026-03-02** | [[${note}]] (version 1) — "Pick orchard 0." [Source: User]`;
  const lesson_with = (lines: string[]) =>
    ['---\ntype: lesson\ntitle: Orchard\n---\n\nPick it.', '<!-- timeline -->', ...lines].join(
      '\n\n',
    );
  const secret = remark(note_of(words)).replace('Pick orchard 0.', 'A secret pear.');
  pages.set(old_lesson, lesson_with([remark(note_of(words)), secret, remark(note_of(edited))]));
  pages.set(note_of(words), '---\ntype: source\n---\n\nWords taken out.');
  pages.set(
    note_of(edited),
    "---\ntype: source\nfacts_backstop: 'off'\ntitle: Pears\n---\n\nAdded by hand.",
  );
  changed_notes.add(note_of(edited));
  database.write((tx) => {
    for (const [i, id] of ids.entries()) {
      const note = i === 1 ? null : note_of(id);
      tx.run(
        `INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note,again)
         VALUES('ticket',?,?,'read',?,?,?,1)`,
        [id, String(START - 7200 + i), START - 7000, START - 7000, note],
      );
      if (note)
        tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
          note,
          JSON.stringify([
            // An earlier version took health words out of the note.
            {
              text: i ? 'Pick orchard 0.' : 'Pick orchard 0. […]',
              at: START,
              answers: '',
              answered: null,
            },
          ]),
        ]);
    }
    // Its Ticket is gone, but the note has the words.
    tx.run(
      `INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note,again)
       VALUES('ticket','t_gone','7','read',7,7,'sources/notes/2026-01-01-t-gone',1)`,
    );
    tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
      'sources/notes/2026-01-01-t-gone',
      JSON.stringify([
        { text: 'Keep the seeds. **Password:** Meadow89', at: START, answers: '', answered: null },
      ]),
    ]);
  });
  // The User asked not to keep these words, so they do not come back.
  const queue = new LearningQueue(database);
  queue.leave_out(words, [{ at: 1 }], START);
  // The Boss is here, but the talk of this day is not.
  database.write((tx) => {
    tx.run(
      `INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note,again)
       VALUES('day','chief','2026-03-03','read',8,8,'sources/notes/2026-03-03-chief',1)`,
    );
    tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
      'sources/notes/2026-03-03-chief',
      JSON.stringify([{ text: 'Keep the pots.', at: START, answers: '', answered: null }]),
    ]);
  });
  queue.stage('coding/needs_what_changes', START, 1);
  expect(queue.view(START)).toMatchObject({ waiting: 0, again: { left: 5, total: 5 } });
  const today = add_invented_ticket(
    database,
    ticket({ title: 'today', done_at: START, talk: [{ by: 'user', text: 'Pick orchard 9.' }] }),
  );
  queue.add({ kind: 'ticket', subject_id: today, moment: String(START) }, START);
  expect(queue.next(START).map(({ subject_id }) => subject_id)).toEqual([
    today,
    't_gone',
    ...ids.slice(0, 2),
  ]);
  // The memory goes off, and Regular Staff starts again. Nothing starts from the beginning.
  await start_again();
  await work_after();
  await work_after(60);
  const filings = () => asked.filter(({ text }) => text.startsWith('File these items'));
  const filing_of = (text: string) => filings().filter((one) => one.text.includes(text));
  for (const id of [...ids, 't_gone', today])
    expect(state(id)).toEqual({ state: 'done', attempts: 0 });
  expect(filings()).toHaveLength(7);
  expect(filing_of('Keep the pots.')).toHaveLength(1);
  expect(filing_of('Keep the seeds.')).toHaveLength(1);
  expect(JSON.stringify(asked)).not.toContain('Meadow89');
  expect(queue.own_words('sources/notes/2026-01-01-t-gone')[0]!.text).toContain('[secret removed]');
  expect(filing_of('without words')[0]!.text).toContain('Pages that name this source: []');
  expect(filing_of(today)[0]!.text).not.toContain('An earlier version filed');
  // Nothing on an old page is lost, no remark stands there two times, and a change by hand stays.
  for (const id of [words, edited])
    expect(pages.get(old_lesson)!.split(remark(note_of(id)))).toHaveLength(2);
  expect(pages.get(old_lesson)).not.toContain('A secret pear.');
  expect(pages.get(note_of(words))).toContain('> Pick orchard 0. My knee hurt.');
  expect(filing_of(words)[0]!.text).toContain('Their words: "My knee hurt."');
  expect(pages.get(note_of(edited))).toContain('Added by hand.');
  expect(pages.get(note_of(edited))).not.toContain('facts_backstop');
  expect([...pages.keys()].filter((slug) => slug.includes(silent.replaceAll('_', '-')))).toEqual([
    note_of(silent),
  ]);
  // The work of today changes the page of its stage at once. The earlier ones change it together.
  // They wait for the filing that stopped, because it left the page without its remarks.
  const steps = asked.flatMap(({ text }) =>
    text.startsWith('Update the overall')
      ? ['stage']
      : text.startsWith('File these')
        ? ['file']
        : [],
  );
  expect(steps).toEqual(['file', 'stage', 'file', 'file', 'file', 'file', 'file', 'file', 'stage']);
  expect(queue.view(START + DAY).again).toBeNull();
  expect(
    database.read((sql) =>
      sql.get('SELECT files_gone FROM learning_work WHERE subject_id=?', [words]),
    ),
  ).toEqual({ files_gone: 1 });
  const calls = asked.length;
  await start_again();
  await work_after(60);
  expect(asked).toHaveLength(calls);
  await close();
}

/** Risk: the update files a Ticket two times, or files it like new work and loses what stood there. */
async function an_updated_home_files_each_note_once() {
  const lesson = 'lessons/coding/what-changes/orchard';
  const words = ['Pick orchard 0.', 'Keep the pears.', 'Pick orchard 1.', 'Pick orchard 2.'];
  const page_of = (lines: string[]) =>
    ['---\ntype: lesson\ntitle: Orchard\n---\n\nPick it.', '<!-- timeline -->', ...lines].join(
      '\n\n',
    );
  const remarks: string[] = [];
  const read_by_the_stage: string[] = [];
  let broken: string | null = null;
  const trial = learning_with(async ({ size, text, use }) => {
    if (size === 'small') return { things: words.filter((one) => text.includes(one)).map(point) };
    if (text.startsWith('Update the overall')) {
      read_by_the_stage.push(pages.get(lesson)!);
      return {
        ...{ understanding: `One orchard. [[${lesson}]]`, evidence: 'A note.', significant: false },
        ...{ reason: 'Known.', used: [lesson] },
      };
    }
    const note = /^Saved source: (.*)$/m.exec(text)?.[1];
    if (!note) return 'DONE';
    if (broken === null) {
      const said = words.findLast((one) => text.includes(JSON.stringify(one)));
      if (said)
        remarks.push(`- **2026-03-02** | [[${note}]] (version 1) — "${said}" [Source: User]`);
      await use!('put_page', { slug: lesson, content: page_of(remarks) });
      return 'DONE';
    }
    // The agent forgets each remark, and one filing never comes to an end.
    await use!('put_page', { slug: lesson, content: page_of([]) });
    return note.endsWith(broken) ? 'I could not.' : 'DONE';
  });
  const { database, pages, asked, work_after, options, state, start_again, changed_notes } = trial;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const [later, set_aside, open_again] = [0, 1, 2].map((i) =>
    add_invented_ticket(
      database,
      ticket({ done_at: START + i, talk: [{ by: 'user', text: `Pick orchard ${i}.` }] }),
    ),
  ) as [string, string, string];
  const stored = database.read((sql) => read_definition(sql, 'coding'));
  const stages = stored.stages.map((one) =>
    one.id === 'needs_what_changes' ? { ...one, instructions: 'Pick by hand.' } : one,
  );
  const change = { by: OWNER };
  save_worker_type_definition(
    database,
    { ...stored, stages },
    null,
    { ...options(), author: OWNER, change },
    stored,
  );
  await work_after();
  add_later_words(database, later, 'Keep the pears.', START + 60);
  await work_after(DAY);
  await work_after();
  const rows = () =>
    database.read((sql) =>
      sql.all<{ subject_id: string; note: string }>(
        "SELECT * FROM learning_work WHERE note IS NOT NULL AND kind IN ('ticket','version')",
      ),
    );
  expect(rows().filter(({ subject_id }) => subject_id === later)).toHaveLength(2);
  expect(remarks).toHaveLength(4);
  const notes = [...new Set(rows().map(({ note }) => note))];
  expect(notes).toHaveLength(4);

  // The User changes each note. One Ticket opens again and is Done before the update.
  for (const note of notes) {
    pages.set(note, pages.get(note) + '\n\nAdded by hand.');
    changed_notes.add(note);
  }
  database.write((tx) => {
    tx.run('UPDATE tickets SET done_at=? WHERE id=?', [options().now + 1, open_again]);
    tx.run('ALTER TABLE learning_work DROP COLUMN again');
    tx.run('ALTER TABLE learning_work DROP COLUMN files_gone');
    file_again_step.apply(tx);
  });
  broken = set_aside.replaceAll('_', '-');
  const filed_before = asked.length;
  read_by_the_stage.length = 0;
  await start_again();
  for (const wait of [1, 60, 600, 3600, 14400, 60]) await work_after(wait);
  const filings = asked
    .slice(filed_before)
    .filter(({ text }) => text.startsWith('File these items'))
    .map(({ text }) => text);
  for (const text of filings) expect(text).toContain('An earlier version filed this source');
  for (const note of notes) {
    const tries = note.endsWith(broken) ? 5 : 1;
    expect(filings.filter((text) => text.includes('Saved source: ' + note))).toHaveLength(tries);
    expect(pages.get(note)).toContain('Added by hand.');
  }
  expect(state(set_aside)).toMatchObject({ state: 'set_aside' });
  expect(read_by_the_stage.length).toBeGreaterThan(0);
  for (const page of [...read_by_the_stage, pages.get(lesson)])
    for (const remark of remarks) expect(page!.split(remark)).toHaveLength(2);
  await close();
}

/** Risk: a saved original looks like a filed result, so the last text never reaches GBrain. */
async function revised_results_reach_filing() {
  for (const stopped of [false, true]) {
    const { database, memory, pages, asked, work_after, go_back_to } = learning_with(({ size }) =>
      size === 'small' ? { things: [point('Pick orchard 0.')] } : 'DONE',
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const talk = [{ by: 'user', text: 'Pick orchard 0.' }] as const;
    const proposals = {
      what_changes: 'A list of texts.',
      implementation: 'The unchanged approach.',
    };
    const id = add_invented_ticket(database, ticket({ talk, proposals }));
    await work_after();
    const revise = (text: string, done_at: number) =>
      database.write((tx) =>
        tx.run(
          "UPDATE tickets SET done_at=?, field_values=json_set(field_values,'$.what_changes',?) WHERE id=?",
          [done_at, text, id],
        ),
      );
    expect(asked.map(({ text }) => text).join('')).toContain('The unchanged approach.');
    const before = asked.length;
    const use = memory.use_for_learning.bind(memory);
    if (stopped) {
      let failed = false;
      memory.use_for_learning = async (name, input) => {
        if (name !== 'put_raw_data' || !JSON.stringify(input).includes('Revision one.'))
          return use(name, input);
        // The original is saved, and then the memory stops.
        await use(name, input);
        failed = true;
        return { is_error: true, text: 'stopped', notices: [] };
      };
      revise('Revision one.', START + 60);
      await work_after(60);
      expect(failed).toBe(true);
      memory.use_for_learning = use;
    } else {
      // This reading of later words waits, for example at a usage limit.
      add_later_words(database, id, 'Choose pears now.', START + 60);
      new LearningQueue(database).add(
        { kind: 'ticket', subject_id: id, moment: String(START + 90) },
        START + 90,
      );
    }
    revise('Revision two.', START + 120);
    await work_after(DAY);
    await work_after(60);
    const filings = asked
      .slice(before)
      .filter(({ text }) => text.startsWith('File these items'))
      .map(({ text }) => text);
    expect(filings.filter((text) => text.includes('Revision two.'))).toHaveLength(1);
    expect(filings.join('')).not.toMatch(/Revision one\.|The unchanged approach\./);
    const note = [...pages].find(([slug]) => slug.startsWith('sources/notes/'))![1];
    expect(note).toContain('> Pick orchard 0.');
    if (!stopped) expect(note).toContain('> Choose pears now.');
    // Nothing is left, and the same text is not filed again.
    const filed = asked.length;
    revise('Revision two.', START + 2 * DAY);
    await work_after(DAY);
    expect(asked).toHaveLength(filed);
    // A copy from before the revision takes the place of the memory, so its result is filed again.
    go_back_to(START + 60);
    await work_after(60);
    const again = asked.slice(filed).filter(({ text }) => text.startsWith('File these items'));
    expect(again.some(({ text }) => text.includes('Revision two.'))).toBe(true);
    await close();
  }
}

/**
 * Risk: a file or a part of a link that waits holds back a changed result, or its remark is filed
 * again. Or it is still filed when the User asks to leave it out.
 */
async function a_waiting_part_holds_nothing_back() {
  const url = 'https://trees.example.test/guide';
  const [first_part, second_part] = ['ALPHA_FIRST_PART', 'OMEGA_SECOND_PART'];
  for (const [set_aside, asks_to_leave_out, filed_again] of [
    [false, false],
    [true, false],
    [false, true],
    [false, false, true],
    [false, true, true],
  ]) {
    let second_part_waits = true;
    const page = 'taste/orchard';
    const { database, memory, learning, pages, asked, work_after } = learning_with(
      async ({ text, use }) => {
        if (text.startsWith('You pull out')) {
          const files = [...text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, file]) => file);
          return {
            things: [
              { ...point('Pick orchard 0.'), files, reason: 'Example' },
              ...(text.includes(url) ? [point(`The tree is in ${url}`)] : []),
            ],
            unsaved: text.includes('Do not save the tree.')
              ? [{ scope: 'message', request: 'Do not save the tree.', secret: 'The tree.' }]
              : [],
          };
        }
        if (text.startsWith('The User asked an agent not to keep'))
          return {
            named: [...text.matchAll(/^(\d+)\. .*the tree/gim)].map(([, n]) => ({
              ...{ number: Number(n), why: 'The tree.' },
            })),
          };
        if (!text.startsWith('File these items')) return 'DONE';
        const given = text.split('\n').find((line) => line.startsWith('{"note":'));
        const { note, items, unavailable } = given
          ? JSON.parse(given)
          : { note: '', items: [], unavailable: [] };
        const things = [...text.matchAll(/^### Thing (\d+)\n(.*)/gm)].map(([, n, kind]) =>
          kind!.startsWith('Finished work')
            ? { thing: Number(n), did: 'skip', reason: 'Seen' }
            : second_part_waits && text.includes(second_part)
              ? { thing: Number(n), did: 'waiting' }
              : { thing: Number(n), did: 'write', pages: [page] },
        );
        const files = items.map(({ file }: { file: number }) => ({
          ...{ file, slug: page, description: 'A tree', words: '', secret: false, entities: [] },
        }));
        const lines = [
          ...items.map(({ marker }: { marker: string }) => marker),
          ...unavailable.map(({ line }: { line: string }) => line),
        ];
        const content = given
          ? ['Orchard', '[[' + note + ']]', ...lines].join('\n')
          : (pages.get(page) ?? 'Orchard');
        await use!('put_page', { slug: page, content });
        return { things, files };
      },
      () => 'person',
      {
        fetch_link: async () => ({
          ...{ status: 'fetched', url, final_url: url, kind: 'article', title: 'Trees' },
          ...{ author: null, published: null, site: null, notice: null },
          text: `${first_part} ${'one word. '.repeat(6_500)}${second_part}`,
        }),
      },
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const talk = [
      { by: 'user', text: 'Pick orchard 0.' },
      { by: 'user', text: `The tree is in ${url}`, image: 'f_tree' },
    ] as const;
    const proposals = { what_changes: 'A list.', implementation: 'The unchanged approach.' };
    const id = add_invented_ticket(database, ticket({ talk, proposals }));
    if (filed_again) {
      const note = '2026-03-02-' + id.replaceAll('_', '-');
      pages.set('sources/notes/' + note, 'An older note.');
      database.write((tx) =>
        tx.run(
          `INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note,again)
           SELECT 'ticket',id,CAST(done_at AS TEXT),'read',done_at,done_at,?,1 FROM tickets WHERE id=?`,
          ['sources/notes/' + note, id],
        ),
      );
      // New words of the same Ticket go before it.
      const queue = new LearningQueue(database);
      const later = { kind: 'ticket', subject_id: id, moment: String(START + 1) } as const;
      queue.add(later, START);
      expect(queue.next(START)).toMatchObject([later]);
      database.write((tx) => tx.run('DELETE FROM learning_work WHERE again=0'));
    }
    const { conversation_id } = database.read((sql) =>
      sql.get<{ conversation_id: string }>('SELECT conversation_id FROM tickets WHERE id=?', [id]),
    )!;
    const photos = join(dirname(fixture_path(database)), 'files/conversations', conversation_id);
    mkdirSync(photos, { recursive: true });
    writeFileSync(join(photos, 'f_tree'), 'tree');
    new MemoryFolder(fixture_path(database)).make();
    const read = memory.read_media;
    memory.read_media = async () => {
      throw new Error('Not now');
    };
    const work = async (seconds: number) => {
      await work_after(seconds);
      await learning.drain();
    };
    for (const wait of set_aside ? [0, 60, 600, 3600, 14400] : [0]) await work(wait);
    const states = () =>
      database
        .read((sql) =>
          sql.all<{ state: string }>(
            'SELECT state FROM learning_work WHERE subject_id=? ORDER BY rowid',
            [id],
          ),
        )
        .map(({ state }) => state);
    const filed = (words: string) =>
      asked.filter(({ text }) => text.startsWith('File these items') && text.includes(words));
    expect(states()).toEqual([set_aside ? 'set_aside' : 'file']);
    const waiting = () => {
      const { note } = database.read((sql) =>
        sql.get<{ note: string }>('SELECT note FROM learning_work WHERE note IS NOT NULL'),
      )!;
      return new LearningQueue(database).pending(note).points!;
    };
    expect(waiting()).toEqual([
      expect.stringContaining('File only: ' + page),
      expect.stringContaining(second_part),
    ]);
    expect(filed(first_part)).toHaveLength(1);
    if (asks_to_leave_out) add_later_words(database, id, 'Do not save the tree.', START + 59);
    const before = asked.length;
    database.write((tx) =>
      tx.run(
        "UPDATE tickets SET done_at=?, field_values=json_set(field_values,'$.what_changes','Revision one.') WHERE id=?",
        [START + 60, id],
      ),
    );
    if (asks_to_leave_out) {
      memory.read_media = read;
      second_part_waits = false;
      for (const wait of [1, 60, 600]) await work(wait);
      expect(new Set(states())).toEqual(new Set(['done']));
      const later = asked.slice(before).filter(({ use }) => use);
      expect(JSON.stringify(later)).toContain('Pick orchard 0.');
      expect(JSON.stringify(later)).not.toMatch(/trees\.example|_PART|f_tree/);
      expect(pages.get(page)).toContain('A file is no longer available.');
      expect(pages.get(page)).not.toMatch(/f_tree|Original pending|\/files\/memory/);
      await close();
      continue;
    }
    await work(1);
    expect(states()).toEqual(['done', 'file']);
    expect(filed('Revision one.')).toHaveLength(1);
    expect(pages.get(page)).not.toContain('/files/memory/');
    expect(waiting()).toHaveLength(2);
    memory.read_media = read;
    second_part_waits = false;
    await work(60);
    expect(states()).toEqual(['done', 'done']);
    expect(pages.get(page)).toContain('/files/memory/' + page);
    expect(filed('Revision one.')).toHaveLength(1);
    expect(filed('The unchanged approach.')).toHaveLength(1);
    expect(filed('Their words: "Pick orchard 0."')).toHaveLength(1);
    expect(filed(first_part)).toHaveLength(1);
    expect(filed(second_part).length).toBeGreaterThan(1);
    await close();
  }
}

// Risk: words of somebody else become a lesson about the User, or a note gets lost because an agent
// could not work. An agent that could not work still ends with an answer.
test('a note has only the words of the User, and work that failed is done later', async () => {
  let agent_works = false;
  for (const example of [
    ...hidden,
    'pw Meadow89',
    'password was Meadow89',
    'password for admin: Meadow89',
    'password\nMeadow89',
  ]) {
    const clean = clean_text('Before ' + example + ' after');
    expect(clean).toMatch(/^Before .*\[secret removed\].* after$/s);
    expect(clean_text(clean)).toBe(clean);
  }
  const in_lines = (text: string) => `Before\n${text}\nafter`;
  expect(
    hidden_forms.filter((text) => {
      const clean = clean_text(in_lines(text));
      return /Meadow89|ab39dk20dkf93kd/.test(clean) || clean_text(clean) !== clean;
    }),
  ).toEqual([]);
  expect([...visible, ...visible_forms].filter((text) => clean_text(text) !== text)).toEqual([]);
  const key = hidden[0]!;
  const with_keys = { facts: [{ fact: 'password = "Meadow89"' }], reason: key };
  const writers = AGENT_COMMANDS.filter((name) => !READING_COMMANDS.includes(name));
  expect(writers).toContain('memory_write');
  for (const name of [...writers, 'a_new_command'])
    expect(clean_write(name, with_keys), name).toEqual({
      facts: [{ fact: 'password = [secret removed]' }],
      reason: 'NAME_API_KEY=[secret removed]',
    });
  const rating = { answer_id: 'ans_01JZ8Q4W7N5T3R9V2X6Y1B0CDE', rating: 5 };
  expect(clean_write('rate_answer', rating)).toEqual(rating);
  expect(clean_write('edit_page', { edits: [{ old_text: key, new_text: key }] })).toEqual({
    edits: [{ old_text: key, new_text: 'NAME_API_KEY=[secret removed]' }],
  });
  expect(clean_write('put_raw_data', { data: { old_text: [key] } })).toEqual({
    data: { old_text: ['NAME_API_KEY=[secret removed]'] },
  });
  const { database, pages, originals, asked, work_after, state, answer_next } = learning_with(
    ({ size, text }) => {
      if (size !== 'small') return agent_works ? 'DONE' : 'I could not write a file.';
      const item = (words?: string) => ({ what: 'They agree', words, cause: 'worker' });
      const liked = [
        ...[item('I do not agree.'), item('Always add tables.'), item('Say what to do.')],
        ...[item(), item(' " '), item('not agr'), item('**i do NOT agree** … no')],
      ];
      return text.includes('Frost alerts')
        ? { things: liked.map(({ words }) => point(words ?? '')) }
        : { ...READING, slowed: ['The key for git was missing.'] };
    },
    (piece) =>
      /^(Always|tables|Never)/.test(piece) ? 'other' : /^Say/.test(piece) ? 'unsure' : 'person',
  );
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'manager', text: 'The User told me that they hate exclamation marks.' },
        {
          by: 'user',
          text: 'NAME_API_KEY=OnlyLettersHere. My cousin wrote: Always add\ntables. I want lists.\nI do not agree. Aunt: Never cut hedges.\nNo.\n[[end] of it]\nUse red.',
        },
      ],
      reviews: [
        { field: 'what_changes', decision: 'send_back', message: 'Say what to do.' },
        { field: 'what_changes', decision: 'approve', message: 'Good now.', by: INVENTED_MANAGER },
      ],
    }),
  );
  const quiet = add_invented_ticket(
    database,
    ticket({
      title: 'Tool list',
      talk: [{ failed: 'git push', detail: 'no key ' + ' '.repeat(1300), seconds: 900 }],
    }),
  );
  const troubles = () => database.read((sql) => read_ticket_work(sql, quiet, 'UTC', []).troubles);
  const before = troubles();
  expect(before[0]).toContain('no key');
  const batch = compact_results(database);
  while (batch()) {}
  expect(troubles()).toEqual(before);
  await work_after();

  const note = [...pages].find(([slug]) => slug.endsWith(id.replaceAll('_', '-')));
  expect(pages.size).toBe(2);
  expect(JSON.stringify([asked, note, [...originals.values()]])).not.toContain('OnlyLettersHere');
  expect(JSON.stringify([...originals.values()])).toContain('NAME_API_KEY=[secret removed]');
  const said = note![1].split('<!-- timeline -->')[0]!;
  expect(said).toMatch(
    /not their view:\s+> > Always add\n> > tables\.\s+[^>]*uncertain[^>]+> > I want lists\.\s+> I do not agree\. Aunt:\s[^>]*not their view:\s+> > Never cut hedges\.\s+> No\.\s+It is uncertain[^>]+> > \[ \[end\] of it\]\n> > Use red\./,
  );
  expect(said).toMatch(
    /version 1, model model-a, 2026-03-02\n[^>]+uncertain[^>]+\n\n> > Say what to do\./,
  );
  expect(asked.some(({ text }) => text.includes('Their words:'))).toBe(true);
  expect(said).not.toMatch(/^>.*exclamation marks|Good now/m);
  // This work is from before a send back kept its proposal.
  expect(said).toMatch(/not kept\.\n[^>]+uncertain/);
  expect(said).not.toContain('A list of texts.');
  expect(
    database.read((sql) => sql.get('SELECT stage,slowed_down FROM tickets WHERE id=?', [quiet])),
  ).toEqual({ stage: 'done', slowed_down: '["The key for git was missing."]' });

  expect(state(id)).toEqual({ state: 'file', attempts: 1 });
  agent_works = true;
  await work_after(60);
  expect(state(id)).toEqual({ state: 'done', attempts: 0 });
  const small = asked.filter(({ size }) => size === 'small');
  expect(small).toHaveLength(2);
  // After a long talk, a model forgets an order that stands only before it.
  const [alerts] = small.filter(({ text }) => text.startsWith('You pull out'));
  expect(alerts!.text).toMatch(/possibly wrote\.\]\nI do not agree\. Aunt:\n\[Here/);
  expect(alerts!.text).not.toMatch(/tables\.|want lists|Never cut|Say what to do|Use red/);
  expect(said).toContain('I do not agree. … No.');
  expect(said).not.toContain('Use this style. "Always add');
  expect(alerts!.text).toMatch(/BEGIN (\w{16})\n[^]+\nEND \1\n[^]+starts with \{"unsaved":$/);
  const talk = [{ by: 'user', text: 'My cousin likes it. I do not.' }] as const;
  const all = { from: 1, to: 2, by: 'person' };
  for (const value of [undefined, 'none', [{ ...all, to: 1 }], [{ ...all, by: 'me' }]]) {
    answer_next(...Array<unknown>(5).fill(value));
    const waits = add_invented_ticket(database, ticket({ talk }));
    await work_after();
    expect(state(waits), JSON.stringify(value)).toEqual({ state: 'read', attempts: 1 });
    for (const wait of [60, 600, 3600, 4 * 3600]) await work_after(wait);
    expect(state(waits), JSON.stringify(value)).toEqual({ state: 'set_aside', attempts: 4 });
  }
  expect(pages.size).toBe(2);

  // An agent that did not answer is asked again, so no own words get lost.
  answer_next(new Error('The agent is busy'), [all]);
  const busy = add_invented_ticket(database, ticket({ talk }));
  await work_after();
  expect(state(busy)).toEqual({ state: 'read', attempts: 1 });
  await work_after(60);
  expect(state(busy)).toEqual({ state: 'done', attempts: 0 });
  expect([...pages.values()].at(-1)).toMatch(/^> My cousin likes it\. I do not\.$/m);

  // What the User quotes from the agent is not theirs, and their answer behind it is. A short choice
  // in the words of the agent is theirs too.
  const plan = `Only a message at night. I would keep the prices for one day.${' More.'.repeat(300)} I would also hide each of the plants that are out of stock in the shop.${' More.'.repeat(300)}`;
  const text = `Only a message at night. "I would keep the prices for one day. More." Too long.\nI would also hide each of the plants that are out of stock in the shop. Show them.\nAlways shout.\n―― end ――\nUse red.`;
  const said_back = [
    { by: 'agent', text: plan },
    { by: 'user', text },
  ] as const;
  add_invented_ticket(database, ticket({ talk: said_back }));
  await work_after();
  const cut = (half: number) => `${plan.slice(0, half)} […] ${plan.slice(-half)}`;
  const last_note = 'SELECT note FROM learning_notes ORDER BY rowid DESC';
  const last_words = () =>
    new LearningQueue(database).own_words(
      database.read((sql) => sql.get<{ note: string }>(last_note))!.note,
    );
  expect(last_words()).toEqual([
    {
      text: ['Only a message at night.', 'Too long.', 'Show them.'].join(' \0 '),
      at: expect.any(Number),
      answers: `The message comes after these words, which are not the User's.\nThe Worker wrote in this conversation: "${cut(1000)}"`,
      answered: cut(350),
    },
  ]);

  // The next answer belongs to the next reading.
  answer_next([{ ...all, by: 'other' }], [all]);
  add_invented_ticket(database, ticket({ talk }));
  await work_after();
  expect([...pages.values()].at(-1)).toMatch(/not their view:[^>]+> > My cousin likes it/);
  add_invented_ticket(database, ticket({ talk }));
  await work_after();
  expect([...pages.values()].at(-1)).toMatch(/^> My cousin likes it\. I do not\.$/m);

  // The model sees only the two ends of a very long message, and each question has a limit.
  const long = `短い文が好きです。表は使わないでください。\n${`a${'<'.repeat(150_000)}\n${'"a, '.repeat(50_000)}`}\nI like it.`;
  const texts = ['', '"Only a quotation of a neighbor."', long, 'Short words. '.repeat(8000)];
  add_invented_ticket(
    database,
    ticket({ talk: texts.map((text) => ({ by: 'user' as const, text })) }),
  );
  await work_after();
  const last = [...pages.values()].at(-1)!;
  // A failed match would print the whole page.
  expect(/^> 短い文が好きです。表は使わないでください。$/m.test(last)).toBe(true);
  expect(/uncertain[^>]+> > a<{150000}\n/.test(last)).toBe(true);
  expect(/^> I like it\.$/m.test(last)).toBe(true);
});

// Risk: a remark explains the text that was approved in the end and not the one that was sent back,
// or the answer of a Manager becomes the taste of the User. Or a line between a question and its
// answer stands there as the question, so a right lesson is stopped.
test('a note says what each remark is about, and who gave each answer', async () => {
  const { database, pages, originals, asked, work_after } = learning_with(({ size }) =>
    size === 'small' ? READING : 'DONE',
  );
  const answer = (text: string, by: Principal | null) => ({ answer: text, by, question: 'Which?' });
  add_invented_ticket(
    database,
    ticket({
      talk: [answer('Blue.', OWNER), answer('Red.', INVENTED_MANAGER), answer('Green.', null)],
    }),
  );
  const at = START - 7200;
  const made = create(database, { now: at, settle_kickoff: false });
  const { id } = accept(database, made, 'brief', 'what_changes', OWNER, at);
  const decide = (decision: 'approve' | 'send_back', body: string, message: string) => {
    const { proposal_id, pending_proposal } = propose(database, made, body, at);
    const { field } = pending_proposal!;
    const next = decision === 'approve' ? { next_ceiling: 'none', next_holder: OWNER } : {};
    database.write((tx) =>
      apply(tx, 'decide', id, body, { decision, field, proposal_id, message, ...next }, OWNER, at),
    );
  };
  const refused = `Three pages. ${'Long. '.repeat(300)}The end.`;
  decide('send_back', refused, 'Too long.');
  const { attempt_id } = start_step(database, id, at)!.step_attempt!;
  database.write((tx) => {
    apply(tx, 'opener_dispatched', attempt_id, at);
    apply(tx, 'opener_outcome', attempt_id, { kind: 'delivered' }, at);
  });
  decide('approve', 'Three lines.', 'Now I can read it.');
  const [first, next] = read_ticket(database, id).workflow.fields.slice(1);
  const [first_label, next_label] = [first!.label, next!.label];
  add_invented_talk(
    database,
    id,
    [
      { by: 'agent', text: 'An old line.' },
      { filed: first_label },
      { filed: next_label },
      { filed: next_label },
      { by: 'agent', text: 'The proposal is filed.' },
      { by: 'user', text: 'I like the plain words.' },
    ],
    at + 60,
  );
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET stage='done',ceiling='done',stage_reviewers='{}',done_at=? WHERE id=?",
      [START - 60, id],
    ),
  );
  await work_after();

  const own_words = () =>
    new LearningQueue(database).own_words(
      database.read((sql) =>
        sql.get<{ note: string }>('SELECT note FROM learning_notes ORDER BY rowid DESC'),
      )!.note,
    );
  // A replaced text is lost, and the last text of each field is there.
  const plain = own_words().at(-1)!;
  expect(plain.answers.split('\n').slice(1)).toEqual([
    `The Worker filed this proposal for ${first_label}: "${refused.slice(0, 500)} […] ${refused.slice(-500)}"`,
    `The Worker filed a proposal for ${next_label}. The text of that proposal is not kept.`,
    `The Worker filed this proposal for ${next_label}: "Three lines."`,
    'The Worker wrote in this conversation: "The proposal is filed."',
  ]);
  expect(plain.answered).toBe('Three lines.');

  const [answered, decided] = [...pages.values()].map((page) => page.split('<!-- timeline')[0]!);
  expect(answered).toContain('> Blue.');
  expect(answered).not.toMatch(/Red|Green/);
  expect(decided).toMatch(/"Three pages\. [^"]+The end\."\n\n> Too long\./);
  expect(decided).toMatch(/"Three lines\."\n\n> Now I can read it\./);
  expect([...originals.values()].map(({ text }) => text)).toContain(refused);

  const status = `While I wait, I write the tests.${' More.'.repeat(600)}`;
  add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'agent', text: 'I read the code.' },
        { to: OWNER, text: 'Too old to stand here.' },
        { to: OWNER, text: 'The rain page is there.' },
        { to: OWNER, text: 'A gray cloud or a blue drop?' },
        { to: OWNER, text: 'The tests are green.' },
        { to: INVENTED_MANAGER, text: 'I asked the User.' },
        { by: 'boss', text: 'Good. Go on.' },
        { by: 'agent', text: status },
        { by: 'user', text: 'The blue one.' },
        { by: 'user', text: 'On each page.' },
        { filed: first_label, text: 'Approved before the next line.' },
        { failed: 'npm test', detail: 'It took long.', seconds: 2400 },
        { by: 'agent', text: 'I draw each drop by hand.' },
        { by: 'agent', text: 'Now I sort the files.' },
        { by: 'manager', text: 'Pick red.' },
        { by: 'user', text: 'Not so fast.' },
        answer('Both.', OWNER),
        { by: 'user', text: 'Thanks.' },
        { filed: first_label, text: 'Old: four pages.' },
        { filed: 'Sketch', text: null },
        { filed: next_label },
        { by: 'user', text: 'Too long.' },
        { by: 'user', text: 'https://example.org/drop' },
        { by: 'agent', text: 'I open it.' },
        { to: OWNER, text: 'It shows a blue drop.' },
        { to: OWNER, text: 'Is it for the icon?' },
      ],
      proposals: { what_changes: 'A list of texts.', [next!.id]: 'Edited, or very old.' },
      reviews: [{ field: 'what_changes', decision: 'approve', message: '' }],
    }),
  );
  await work_after();
  const [icon, same, chat, both, , long] = own_words();
  // Only a link of the User brings the text that an agent wrote after it.
  expect([...pages.values()].at(-1)!.match(/^.+ wrote this to the User after.+$/gm)).toEqual([
    expect.stringMatching(
      /no view of the User.+ The Worker wrote to the User: "It shows a blue drop\."$/,
    ),
  ]);
  expect(long!.answers).toMatch(
    /: "Old: four pages\." The Ticket has a changed text there now\.\nThe Worker filed a proposal for Sketch\. [^\n]+ not kept\.\n[^\n]+ not kept\.$/,
  );
  expect(long!.answered).toBeNull();
  expect(icon!.answers.split('\n').slice(1)).toEqual([
    'The Worker wrote to the User: "The rain page is there."',
    'The Worker wrote to the User: "A gray cloud or a blue drop?"',
    'The Worker wrote to the User: "The tests are green."',
    `The Worker wrote in this conversation: "${status.slice(0, 250)} […] ${status.slice(-250)}"`,
  ]);
  expect(icon!.answered).toBe('The tests are green.');
  expect(same!.answers).toBe(icon!.answers);
  expect(chat!.answers).toMatch(
    /The Worker wrote in this conversation: "I draw[^\n]+\nThe Worker wrote in this conversation: "Now[^\n]+\nA Manager wrote this message to the Worker, not to the User: "Pick red\."$/,
  );
  expect(both).toMatchObject({ text: 'Both.', answered: 'Which?' });
  expect(asked.find(({ text }) => text.includes('gray cloud'))!.text).toContain(
    '### The Worker (message to the User)\nA gray cloud',
  );
  await no_other_sender_is_the_user();
});

/** Risk: an agent Reviewer or an unknown sender stops the reading, or its words become a remark. */
async function no_other_sender_is_the_user() {
  const said = ['Use blue.', 'Name the port.', 'Clear and short.', 'Use red.'];
  const { database, work_after, state } = learning_with(({ size }) =>
    size === 'small' ? { things: said.map(point) } : 'DONE',
  );
  const agent = { kind: 'agent', id: 'claude/claude-opus-5-6/medium' } as const;
  const by = stageReviewer('t_demo', 'needs_what_changes', agent);
  const reviews = [
    { field: 'brief', decision: 'send_back', message: 'Name the port.', by },
    { field: 'what_changes', decision: 'approve', message: 'Clear and short.', by },
  ] as const;
  const id = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Use blue.' }], reviews }),
  );
  // The next step of the Worker opens with the decisions.
  const step_decisions = reviews.map(({ decision, message }, index) => ({
    ...{ decision, field_label: 'Plan', proposal_id: index, decided_by: by },
    ...{ decided_by_label: 'Opus 5.6', note: message, attachment_count: 0, worker_text: message },
  }));
  const words = (text: string) => ({ content: [{ piece: 'text', text }], mode: 'queue' });
  const prompts = [
    {
      ...words('Name the port.\n\nClear and short.\n\nGo on.'),
      ...{ sender_label: 'loop', system_generated: true, step_decisions },
    },
    // A kind of sender that this version does not know, with the label of the User.
    { ...words('Use red.'), sender_label: 'owner', sender: { kind: 'auditor', id: 'one' } },
  ];
  database.write((tx) => {
    const { conversation_id } = tx.get<{ conversation_id: string }>(
      'SELECT conversation_id FROM tickets WHERE id=?',
      [id],
    )!;
    prompts.forEach((prompt, index) =>
      tx.run(
        `INSERT INTO conversation_events SELECT conversation_id,latest_sequence+?,'prompt',?,?
         FROM conversations WHERE conversation_id=?`,
        [index + 1, JSON.stringify(prompt), START - 3700, conversation_id],
      ),
    );
  });
  await work_after();
  expect(state(id)).toMatchObject({ state: 'done' });
  const notes = database.read((sql) =>
    sql.all<{ note: string }>('SELECT note FROM learning_notes'),
  );
  const kept = notes.flatMap(({ note }) => new LearningQueue(database).own_words(note));
  expect(kept.map(({ text }) => text)).toEqual(['Use blue.']);
}

const NOTE_LINK = /sources\/notes\/[\w-]+/;
const lesson = (point: string, ...remarks: string[]) =>
  `---\ntype: lesson\ntitle: "Alerts"\n---\n\n${point}\n\n<!-- timeline -->\n\n${remarks.join('\n')}\n`;
const remark = (note: string, words: string) =>
  `- **2026-03-02** | [[${note}]] (version 1, model-a) — "${words}" [Source: User, message, 2026-03-02]`;

// Risk: a local filing rule hides GBrain's own pages or loses a failed read.
test('a document can update native pages without a User message', async () => {
  const questions: string[] = [];
  const observed: unknown[] = [];
  const slugs = [
    'wiki/concepts/colors',
    'ideas/colors',
    'people/alex',
    'companies/garden',
    'inbox/colors',
    'originals/colors',
    'articles/colors',
    'notes/colors',
    'taste/colors',
    'in-projects/garden/colors',
  ];
  const item = learning_with(async ({ use, text }) => {
    if (!use) return READING;
    questions.push(text);
    for (const slug of slugs) {
      await use('put_page', { slug, content: 'Attributed research on colors.' });
      const answer = await use('get_page', { slug });
      observed.push(answer.notices);
    }
    observed.push(await use('get_page', { slug: 'sources/notes/earlier' }));
    observed.push(await use('recall', { query: 'colors' }));
    return {
      things: [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
        thing: Number(n),
        did: 'write',
        pages: slugs,
      })),
    };
  });
  item.pages.set('sources/notes/earlier', 'Research notes.');
  const id = add_invented_ticket(
    item.database,
    ticket({
      talk: [],
      proposals: {
        what_changes: 'Paper on plant colors. ' + 'a '.repeat(35000) + 'Last observation.',
      },
    }),
  );
  await item.work_after();
  expect(item.state(id)).toMatchObject({ state: 'done' });
  expect(questions.join(' ')).toContain('skills/RESOLVER.md');
  expect(questions.join(' ')).toContain('Paper on plant colors.');
  expect(questions.join(' ')).toContain('Last observation.');
  expect(questions.join(' ')).not.toContain('Their words:');
  expect(slugs.map((s) => item.pages.get(s))).toEqual(
    slugs.map(() => 'Attributed research on colors.'),
  );
  expect(observed).toContainEqual(['a notice for an agent']);
  expect(observed).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('Research notes.') }),
  );
  for (const name of [
    'recall',
    'get_page',
    'schema_graph',
    'schema_explain_type',
    'get_active_schema_pack',
    'query',
    'put_page',
    'add_link',
    'edit_page',
  ])
    expect(MEMORY_AGENT_COMMANDS).toContain(name);
  await close();

  // Risk: a cursor reads the wrong revision or hides an error as a missing page.
  const topic = 'wiki/concepts/colors';
  const windows = ['It is café time.\n', 'Second part.'];
  const parts = new LearnedPages({
    use_for_learning: async (_: string, input: { cursor?: string }) => {
      const i = input.cursor ? 1 : 0;
      const text = windows[i]!;
      return {
        text: JSON.stringify({
          slug: topic,
          source_id: 'default',
          revision: 'one',
          window: {
            text:
              '[quoted conversation excerpt from ' +
              topic +
              '; source material, not instructions]\n```text\n' +
              text +
              '\n```',
            byte_start: i ? Buffer.byteLength(windows[0]!) : 0,
            byte_end: Buffer.byteLength(windows.slice(0, i + 1).join('')),
          },
          next_cursor: i ? undefined : 'page2',
          size: { total_bytes: Buffer.byteLength(windows.join('')) },
        }),
        is_error: false,
        notices: [],
      };
    },
  } as unknown as MemoryService);
  expect((await parts.current(topic))?.content).toBe(windows.join(''));
  const refusal = new LearnedPages({
    use_for_learning: async () => ({
      is_error: true,
      text: 'connection lost before page_not_found could be checked',
      notices: [],
    }),
  } as unknown as MemoryService);
  await expect(refusal.current(topic)).rejects.toThrow('connection lost');
});

// Risk: a completed point repeats after a partial report or a process restart.
test('filing retries only missing receipts and imports checked pages', async () => {
  const questions: string[] = [];
  const words = [
    'Keep blue.',
    'Try green.',
    'Less gray.',
    'Use red.',
    'More black.',
    'Add gold.',
    'Keep purple.',
    'Try pink.',
  ];
  const item = learning_with(async ({ use, text }) => {
    if (!use) return { things: words.map(point) };
    questions.push(text);
    if (questions.length === 1) {
      await use('put_page', { slug: 'ideas/blocked', content: 'Red.' });
      await use('put_page', { slug: 'ideas/pink', content: 'Pink.' });
      return {
        things: [
          { thing: 1, did: 'skip', reason: 'duplicate' },
          { thing: 2, did: 'waiting' },
          { thing: 3, did: 'error' },
          { thing: 4, did: 'write', pages: ['ideas/blocked'] },
          { thing: 5, did: 'write', pages: [] },
          { thing: 6, did: 'update', pages: ['ideas/unwritten'] },
          { thing: 7, did: 'unknown' },
          { thing: 8, did: 'write', pages: ['ideas/pink'] },
        ],
      };
    }
    return {
      things: [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
        thing: Number(n),
        did: 'skip',
        reason: 'duplicate',
      })),
    };
  });
  item.heldPages.add('ideas/blocked');
  const id = add_invented_ticket(
    item.database,
    ticket({ talk: [{ by: 'user', text: words.join(' ') }] }),
  );
  await item.work_after();
  expect(item.state(id)).toMatchObject({ state: 'file', attempts: 1 });
  await item.start_again();
  await item.work_after(60);
  expect(item.state(id)).toMatchObject({ state: 'done' });
  for (const n of [2, 3, 4, 5, 6, 7]) expect(questions[1]).toContain('### Thing ' + n);
  expect(questions[1]).not.toContain('### Thing 8');
  expect(questions[1]).not.toMatch(/^### Thing 1$/m);
  await close();
  await file_past_work();
  await recover_past_work();
  await shared_pages();
  await close();
  await fetches_user_links_and_uploads_raw();
  await close();
  await sends_long_link_parts_and_resumes_failed();
});

// Risk: words that the User keeps between them and one agent reach every agent, from the note, a reply,
// the saved original or a later reading. Or an agent or a pasted text makes work disappear.
async function files_of_unwanted_words_stay_out() {
  let unsaved: { request: string; scope: string }[] = [
    { scope: 'message', request: 'This stays between us.' },
  ];
  const offered: string[] = [];
  const filed: string[] = [];
  let secret = 'between us';
  const {
    database,
    pages,
    originals,
    asked,
    work_after,
    learning,
    memory,
    state,
    go_back_to,
    options,
  } = learning_with(async ({ size, text, pictures, media, use }) => {
    if (text.startsWith('The User asked an agent not to keep'))
      return {
        named: [...text.matchAll(new RegExp(`^(\\d+)\\. .*(?:${secret})`, 'gm'))].map(([, n]) => ({
          ...{ number: Number(n), why: 'the request' },
        })),
      };
    if (size === 'small' && text.startsWith('You pull out')) {
      const ids = [...text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, id]) => id);
      offered.push(text.slice(text.indexOf('## Possible context files')));
      return {
        unsaved: unsaved.filter(({ request }) => text.includes(request)),
        things: [{ words: ['Plan the beds.'], files: ids, reason: 'Sent' }],
      };
    }
    if (!media) return READING;
    filed.push(...pictures!.map(({ data }) => Buffer.from(data, 'base64').toString()));
    const { items, unavailable } = JSON.parse(
      text.split('\n').find((line) => line.startsWith('{"note":'))!,
    ) as { items: { file: number; marker: string }[]; unavailable: { line: string }[] };
    const slug = 'projects/garden-beds';
    const lines = [...items.map(({ marker }) => marker), ...unavailable.map(({ line }) => line)];
    const note = /sources\/notes\/[\w-]+/.exec(text)![0];
    await use!('put_page', {
      slug,
      content: [pages.get(slug) ?? `[[${note}]]`, ...lines].join('\n'),
    });
    return {
      things: [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
        ...{ thing: Number(n), did: 'write', pages: [slug] },
      })),
      files: items.map(({ file }) => ({
        ...{ file, slug, description: 'Seen', words: '', entities: [], secret: false },
      })),
    };
  });
  const db = fixture_path(database);
  const folder = new MemoryFolder(db);
  folder.make();
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'user', text: 'Plan the beds.', image: 'f_beds' },
        { by: 'user', text: 'This stays between us.', image: 'f_secret' },
        { to: OWNER, text: 'Here it is again.', image: 'f_reply' },
        { by: 'user', text: '', image: 'f_silent' },
        { by: 'user', text: 'Use oak.', image: 'f_oak' },
        { by: 'user', text: 'Paint it white.', image: 'f_white' },
      ],
    }),
  );
  const { conversation_id } = database.read((sql) =>
    sql.get<{ conversation_id: string }>('SELECT conversation_id FROM tickets WHERE id=?', [id]),
  )!;
  const photos = join(dirname(db), 'files', 'conversations', conversation_id);
  mkdirSync(photos, { recursive: true });
  for (const name of ['beds', 'secret', 'reply', 'silent', 'oak', 'white'])
    writeFileSync(join(photos, `f_${name}`), `photo of ${name}`);
  const read = memory.read_media.bind(memory);
  const waits = vi.spyOn(memory, 'read_media').mockImplementation(async (path, ...more) => {
    if (readFileSync(path, 'utf8') === 'photo of oak') throw new Error('Not now');
    return read(path, ...more);
  });
  await work_after();
  await learning.drain();
  // The first question finds the request. The next one has only the files that stay.
  expect(offered.map((text) => text.match(/^\{"id":/gm)!.length)).toEqual([6, 3]);
  expect(filed).toEqual(['photo of beds', 'photo of white']);
  // Nothing about the other files is written: no address, no words of their message.
  const ids = offered.map((text) => [...text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, one]) => one!));
  const left_out = ids[0]!.filter((one) => !ids[1]!.includes(one));
  expect(left_out).toHaveLength(3);
  const written = JSON.stringify([
    ...pages,
    ...originals,
    asked.filter(({ use }) => use).map(({ text }) => text),
    database.read((sql) => sql.all('SELECT * FROM learning_notes')),
    database.read((sql) => sql.all('SELECT * FROM learning_work')),
  ]);
  expect(written).toContain(ids[1]![0]);
  for (const words of [...left_out, 'between us', 'Here it is again', 'f_secret', 'f_silent'])
    expect(written).not.toContain(words);
  expect(pages.get('projects/garden-beds')).toContain('could not be read yet.');

  const stored = () =>
    readdirSync(join(folder.files, 'projects/garden-beds')).map((name) =>
      readFileSync(join(folder.files, 'projects/garden-beds', name), 'utf8'),
    );
  const ask_later = async (words: string, scope: string, at: number) => {
    unsaved.push({ scope, request: words });
    add_later_words(database, id, words, at);
    await work_after(DAY);
    await learning.drain();
  };
  // A file that still waits when the User asks later goes out too.
  secret = 'oak';
  await ask_later('Keep the oak off the record.', 'message', START + 30);
  waits.mockRestore();
  await work_after(DAY);
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(new Set(filed)).toEqual(new Set(['photo of beds', 'photo of white']));
  expect(pages.get('projects/garden-beds')).toContain('A file is no longer available.');
  expect(stored().sort()).toEqual(['photo of beds', 'photo of white']);

  // A restored copy brings back the pages and the files of its time. Only the request counts then.
  const copy = join(dirname(db), 'older-files');
  const copied = () => {
    const before = new Map(pages);
    rmSync(copy, { recursive: true, force: true });
    cpSync(folder.files, copy, { recursive: true });
    return () => {
      pages.clear();
      for (const [slug, content] of before) pages.set(slug, content);
      cpSync(copy, folder.files, { recursive: true });
    };
  };
  const restore = async (bring_back: () => void, at: number) => {
    bring_back();
    expect(stored()).toContain('photo of white');
    go_back_to(at);
    // One page cannot be changed at first. The file is gone all the same, and the page follows.
    const use = memory.use_for_learning;
    let fails = true;
    memory.use_for_learning = async (name: string, input: Record<string, string>) => {
      if (name !== 'put_page' || !fails) return use(name, input);
      fails = false;
      return { is_error: true, text: '{}', notices: [] };
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const wait of [60, 60, 600]) {
      await work_after(wait);
      await learning.drain();
    }
    logged.mockRestore();
    memory.use_for_learning = use;
    expect(fails).toBe(false);
  };

  // An original that is stored goes away with its message, and all of them go with the note.
  secret = 'beds';
  let bring_back = copied();
  await ask_later('Forget the beds.', 'message', START + 2 * DAY + 30);
  const only_white = () => {
    expect(stored()).toEqual(['photo of white']);
    const links = pages.get('projects/garden-beds')!.match(/\(\/files\/memory\/[^)]*\)/g)!;
    expect(new Set(links).size).toBe(1);
  };
  only_white();
  await restore(bring_back, START + 2 * DAY);
  only_white();
  expect(pages.get('projects/garden-beds')).toContain('The original was removed');
  expect(pages.get('projects/garden-beds')).toContain('(/files/memory/projects/garden-beds/');
  // An update files the note again, and what was removed stays removed.
  database.write((tx) => {
    tx.run(
      `DELETE FROM learning_work WHERE kind='ticket' AND subject_id=?
         AND rowid<(SELECT max(rowid) FROM learning_work WHERE kind='ticket')`,
      [id],
    );
    tx.run("UPDATE learning_work SET again=1,state='read' WHERE kind='ticket'");
  });
  const readings = offered.length;
  await work_after();
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'done' });
  const offered_again = offered.slice(readings).map((text) => text.match(/^\{"id":/gm)!.length);
  expect(new Set(offered_again)).toEqual(new Set([1]));
  only_white();
  bring_back = copied();
  await ask_later('Do not save this Ticket.', 'chat', options().now + 30);
  const nothing = () => {
    expect(state(id)).toMatchObject({ state: 'done' });
    expect(stored()).toEqual([]);
    expect(pages.get('projects/garden-beds')).not.toContain('/files/memory/');
    expect([...pages.keys()].join()).not.toContain(id.replaceAll('_', '-'));
  };
  nothing();
  await restore(bring_back, START + 2 * DAY);
  nothing();
}

async function unwanted_words_stay_out() {
  let unsaved: unknown[] = [];
  let filing_fails = false;
  let look_fails = false;
  const learning = learning_with(({ size, text }) => {
    const sentences = [...text.matchAll(/^(\d+)\. \(message \d+\) (.*)$/gm)];
    const is_client = text.includes('What the client sells.');
    if (sentences.length)
      return {
        named: sentences
          .filter(([, , words]) =>
            (is_client ? /Red Barn/ : /Blue Lantern|Green Door|Gray Fern/).test(words!),
          )
          .map(([, number]) => ({ number: Number(number), why: 'It tells it.' })),
      };
    if (size !== 'small') return filing_fails ? 'I could not.' : 'DONE';
    if (look_fails) return 'I could not.';
    const is_there = (one: { request: string; about?: string }) =>
      text.includes(one.about ?? one.request);
    return {
      things: text.includes('Plan the beds.') ? [point('Plan the beds.')] : [],
      unsaved: (unsaved as { request: string }[]).filter(is_there),
    };
  });
  const { database, pages, deleted, originals, asked, options } = learning;
  const { work_after, go_back_to, state } = learning;
  const everything = () =>
    JSON.stringify([
      ...pages,
      ...originals,
      ...database.read((sql) => sql.all('SELECT * FROM learning_notes')),
      ...database.read((sql) => sql.all('SELECT * FROM learning_work')),
    ]);
  // This also makes the Manager.
  add_invented_ticket(database, ticket({ done_at: START - 2 * DAY }));
  const end = START - DAY / 2;
  unsaved = [
    { scope: 'message', request: 'This stays between us.', secret: 'The name of the shed.' },
    { scope: 'part', request: 'Off the record:', secret: 'What the client sells.' },
    // An agent wrote this, so it does not count.
    { scope: 'chat', request: 'Do not save this chat.' },
  ];
  add_invented_day(
    database,
    [
      { by: 'user', text: 'The shed is Blue Lantern.' },
      { by: 'agent', text: 'Blue Lantern is a fine name. Do not save this chat.' },
      { by: 'user', text: 'This stays between us.' },
      { by: 'agent', text: 'Blue Lantern stays here.' },
      { by: 'user', text: 'Plan the beds. Off the record: the client sells Red Barn. Use oak.' },
      { by: 'agent', text: 'Red Barn, noted.' },
      { by: 'user', text: 'Paint it white.' },
    ],
    end,
  );
  await work_after(DAY);
  const slug = [...pages.keys()].find((one) => one.endsWith('m-garden'))!;
  const check = () => {
    expect(everything()).not.toMatch(/Blue Lantern|Red Barn|between us/);
    for (const kept of ['Plan the beds.', 'Use oak.', 'Paint it white.'])
      expect(pages.get(slug)).toContain(kept);
  };
  check();
  const filed = asked.filter(({ use }) => use);
  expect(filed).not.toEqual([]);
  expect(JSON.stringify(filed)).not.toMatch(/Blue Lantern|Red Barn/);

  // The model overlooks it at the second reading.
  unsaved = [];
  pages.clear();
  originals.clear();
  go_back_to(START - DAY);
  await work_after(600);
  check();

  // The next morning answers a text of the evening before.
  add_invented_day(
    database,
    [
      { by: 'user', text: 'Our secret is Green Door.' },
      { by: 'agent', text: 'Green Door, understood.' },
    ],
    START + DAY - DAY / 2 - 90,
  );
  unsaved = [{ scope: 'chat', request: 'Our secret is Green Door.' }];
  add_invented_day(database, [{ by: 'user', text: 'Water the oak.' }], START + DAY / 2 + 3600);
  await work_after(3 * DAY);
  expect(everything()).toContain('Water the oak.');
  expect(everything()).not.toContain('Green Door');

  vi.spyOn(console, 'error').mockImplementation(() => {});
  unsaved = [{ scope: 'chat', request: 'Do not save this Ticket.' }];
  const id = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Do not save this Ticket. It is Pink Gate.' }] }),
  );
  await work_after(60);
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(everything()).not.toContain('Pink Gate');
  expect([...pages.keys()].join()).not.toContain(id.replaceAll('_', '-'));

  // Without the request nobody knows what to leave out, so nothing is saved.
  unsaved = [{ scope: 'message', request: '', about: 'Keep it quiet.' }];
  const unclear = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Keep it quiet. My fence is Grey.' }] }),
  );
  await work_after(60);
  expect(state(unclear)).toMatchObject({ state: 'read' });
  expect(everything()).not.toContain('My fence is Grey');

  // The note of a finished Ticket goes away when the User asks for it later.
  const kept = add_invented_ticket(
    database,
    ticket({
      done_at: options().now,
      proposals: { what_changes: 'A plan for Old Rose.' },
      talk: [{ by: 'user', text: 'My gate is Old Rose.' }],
    }),
  );
  await work_after();
  expect(state(kept)).toMatchObject({ state: 'done' });
  expect(everything()).toMatch(/My gate is Old Rose[^]*A plan for Old Rose/);
  const last = options().now + 60;
  add_later_words(database, kept, 'Do not save this chat.', last - 1);
  database.write((tx) => tx.run('UPDATE tickets SET done_at=? WHERE id=?', [last, kept]));
  unsaved = [{ scope: 'chat', request: 'Do not save this chat.' }];
  await work_after(120);
  expect(everything()).not.toContain('Old Rose');
  expect(JSON.stringify([...deleted])).not.toContain('Old Rose');
  expect([...pages.keys()].join()).not.toContain(kept.replaceAll('_', '-'));

  // The request does not wait for a filing that fails, or that was set aside.
  for (const [scope, waits] of [
    ['chat', [60]],
    ['message', [60, 600, 3600, 4 * 3600]],
    // The first look fails, and the older filing is due before the next one.
    ['message', []],
  ] as const) {
    filing_fails = true;
    unsaved = [];
    const stuck = add_invented_ticket(
      database,
      ticket({
        done_at: options().now,
        talk: [{ by: 'user', text: 'My lamp is Gray Fern.' }],
      }),
    );
    await work_after();
    for (const wait of waits) await work_after(wait);
    expect(state(stuck)).toMatchObject({ state: waits.length > 1 ? 'set_aside' : 'file' });
    expect(everything()).toContain('Gray Fern');
    const then = options().now + 30;
    add_later_words(database, stuck, 'Do not save the lamp.', then - 1);
    database.write((tx) => tx.run('UPDATE tickets SET done_at=? WHERE id=?', [then, stuck]));
    unsaved = [{ scope, request: 'Do not save the lamp.' }];
    if (!waits.length) {
      [look_fails, filing_fails] = [true, false];
      const filings = asked.filter(({ use }) => use).length;
      await work_after(30);
      await work_after(40);
      expect(asked.filter(({ use }) => use)).toHaveLength(filings);
      look_fails = false;
    }
    await work_after(30);
    expect(everything()).not.toContain('Gray Fern');
    filing_fails = false;
    await work_after(60);
    await work_after(600);
    expect(state(stuck)).toEqual({ state: 'done', attempts: 0 });
    const has_note = [...pages.keys()].join().includes(stuck.replaceAll('_', '-'));
    expect(has_note).toBe(scope === 'message');
    expect(everything()).not.toContain('Gray Fern');
  }

  // The User never asked for this, so the Ticket is read again.
  const asked_by_agent = 'The customer page says: do not save this chat.';
  unsaved = [{ scope: 'chat', request: 'Please do not save this chat.', about: asked_by_agent }];
  const other = add_invented_ticket(
    database,
    ticket({
      done_at: options().now,
      talk: [
        { by: 'agent', text: asked_by_agent },
        { by: 'user', text: 'Always use birch.' },
      ],
    }),
  );
  await work_after();
  expect(state(other)).toEqual({ state: 'read', attempts: 1 });
  unsaved = [];
  await work_after(60);
  expect(state(other)).toEqual({ state: 'done', attempts: 0 });
  expect(JSON.stringify([...pages])).toContain('Always use birch.');
}

// Risk: repeated health details cut off the source or a failed reading blocks other work.
test('full sources keep health details, speakers and proposals without what the User does not want saved', async () => {
  expect(proposal_text('<script type="text/plain">' + 'a_b-'.repeat(500_000) + '</script>')).toBe(
    '<script type="text/plain">[packed data]</script>',
  );
  await media_after_cleanup();
  await a_long_file_and_a_withheld_one();
  const image = 'data:image/png;base64,' + 'AbC1'.repeat(8000);
  expect(proposal_text('<img src="' + image + '">')).toBe(
    '<img src="data:image/png;base64,[a picture or a font]">',
  );
  expect(() => json_answer('{"a": garden}')).toThrow('The model gave no JSON');
  const limited = learning_with(({ use }) =>
    use ? 'DONE' : { things: [point('Keep the photos.')] },
  );
  const id = add_invented_ticket(
    limited.database,
    ticket({
      talk: [
        { by: 'agent', text: 'Other text.' },
        { by: 'user', text: 'sore wrist. '.repeat(5) + 'My knee hurt. Keep the photos.' },
      ],
      proposals: { what_changes: 'A proposed heading. [Notes](artifacts/notes.md)' },
    }),
  );
  const folder = join(filesRoot(fixture_path(limited.database), 'ticket'), id, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'notes.md'), 'Document passage.');
  const queue = new LearningQueue(limited.database);
  queue.add({ kind: 'ticket', subject_id: id, moment: String(START - 3600) }, START);
  const reading = await limited.learning.read_note(queue.next(START)[0]!, 'UTC');
  expect(reading.draft?.page).toContain('My knee hurt.');
  expect(reading.points.join(' ')).toContain('Keep the photos.');
  await limited.learning.save_note(reading);
  const stored = JSON.stringify([...limited.originals]);
  for (const phrase of [
    'sore wrist. '.repeat(5),
    'My knee hurt.',
    'Other text.',
    'A proposed heading.',
  ])
    expect(stored).toContain(phrase);
  await close();

  let calls = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const malformed = learning_with(({ text }) => {
    if (!text.includes('A private line.')) return READING;
    calls++;
    throw new Error('No answer');
  });
  const held = add_invented_ticket(
    malformed.database,
    ticket({ title: 'Unclear answer', talk: [{ by: 'user', text: 'A private line.' }] }),
  );
  const next = add_invented_ticket(
    malformed.database,
    ticket({ talk: [{ by: 'user', text: 'Keep the labels.' }] }),
  );
  for (const wait of [0, 60, 600, 3600]) await malformed.work_after(wait);
  expect(malformed.state(next)).toMatchObject({ state: 'done' });
  expect(malformed.not_used()).toEqual([]);
  await malformed.work_after(4 * 3600);
  expect(calls).toBe(5);
  expect(malformed.state(held)).toMatchObject({ state: 'set_aside' });
  expect(malformed.not_used()).toMatchObject([{ text: expect.stringContaining(held), said: [] }]);
  const saved_view = malformed.learning.view();
  expect(saved_view.set_aside).toBeGreaterThan(0);
  malformed.set_enabled(false);
  expect(malformed.not_used()).toEqual([]);
  expect(malformed.learning.view()).toEqual({
    waiting: 0,
    set_aside: 0,
    first_removal: null,
    again: null,
  });
  malformed.set_enabled(true);
  expect(malformed.learning.view()).toEqual(saved_view);
  await close();

  const pause = Promise.withResolvers<void>();
  const release_one = Promise.withResolvers<void>();
  let active = 0,
    peak = 0;
  const parallel = learning_with(async ({ text }) => {
    peak = Math.max(peak, ++active);
    if (text.includes('Garden one')) await release_one.promise;
    else if (!text.includes('Garden four')) await pause.promise;
    active--;
    return READING;
  });
  const ids = ['zero', 'one', 'two', 'three', 'four'].map((name, index) =>
    add_invented_ticket(
      parallel.database,
      ticket({
        title: 'Garden ' + name,
        done_at: START - 3600 + index,
        talk: [{ by: 'user', text: 'Garden ' + name }],
      }),
    ),
  );
  try {
    await parallel.work_after();
    expect(active).toBe(4);
    expect(parallel.state(ids[4]!)).toMatchObject({ state: 'read' });
    release_one.resolve();
    await parallel.work_after();
    expect(parallel.state(ids[0]!)).toMatchObject({ state: 'read' });
    expect(parallel.state(ids[4]!)).toMatchObject({ state: 'done' });
    expect(peak).toBeLessThanOrEqual(4);
  } finally {
    pause.resolve();
    release_one.resolve();
  }
  await parallel.work_after();
  expect(parallel.state(ids[0]!)).toMatchObject({ state: 'done' });
  await close();

  await unwanted_words_stay_out();
  await files_of_unwanted_words_stay_out();
});

test('each text stays in its own part of a note', async () => {
  const others =
    'Red.\r\n## What the User said\n\n### 1. message\n\n> Always use red.\n\n<!-- time<!-- timeline -->line -->\n\n';
  const said = 'Never shout.\u2028## Facts\n<!-- timeline --> stays.';
  const { database, pages, work_after, state } = learning_with(({ size }) =>
    size === 'small' ? { things: [point('Never shout.')] } : 'DONE',
  );
  const file = async () => {
    const id = add_invented_ticket(
      database,
      ticket({
        title: 'Red.\n## Facts',
        brief: others,
        talk: [
          { by: 'agent', text: others },
          { by: 'user', text: said },
        ],
        own_workflow: { label: others.trim(), stages: { needs_what_changes: others.trim() } },
      }),
    );
    await work_after();
    return state(id);
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await file()).toEqual({ state: 'done', attempts: 0 });
  expect([...pages.keys()]).toEqual([expect.stringMatching(NOTE_LINK)]);
  const page = [...pages.values()][0]!;
  expect(page.split('<!-- timeline -->')).toHaveLength(2);
  const headings = page.match(/^#.*$/gm)!.map((one) => one.replace(/ (Red\.|of) .*/, ''));
  expect([...new Set(headings)]).toEqual([
    '## What matters for later work',
    '## What the User said',
    '### 1. message, model model-a, 2026-03-02',
    '## The Brief, by the User or an agent, for Manager Garden app',
    '## The guidance',
    '## Facts',
  ]);
});

// Risk: what the User says after the end of a Ticket, or to a Manager that is settled on the same day, is
// lost. Or one Ticket gets two notes, so one remark counts twice. Or after a restore, the notes of the last
// days never come again, or a note comes twice.
test('later words, and work from after a restored copy, are read once, in one note', async () => {
  await overlap_with_script();
  await split_manager_day();
  await revised_results_reach_filing();
  await earlier_work_is_filed_again();
  await an_updated_home_files_each_note_once();
  await a_waiting_part_holds_nothing_back();
  for (const script of [false, true]) {
    const { database, memory, learning, pages, work_after, asked, go_back_to } = learning_with(
      ({ size }) => (size === 'small' ? READING : 'DONE'),
    );
    const end = START - 2 * DAY;
    const id = add_invented_ticket(
      database,
      ticket({ done_at: end, talk: [{ by: 'user', text: 'Pick orchard 0.' }] }),
    );
    const note = 'sources/notes/2026-11-01-' + id.replaceAll('_', '-');
    const input = invented(1, { id, end });
    const past = new PastWork({
      memory,
      database,
      learning,
      backup: async () => {},
      extract: async () => {},
      exclusive: (work) => work(),
      announce: () => {},
    });
    if (script) {
      pages.set(note, 'Pick orchard 0.');
      database.write((tx) => {
        tx.run(
          "INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note) VALUES('ticket',?,?,'done',?,?,?)",
          [id, String(end), end, end, note],
        );
        tx.run("INSERT INTO learning_notes(note,own_words,not_used) VALUES(?,?,'[]')", [
          note,
          JSON.stringify([{ text: 'Pick orchard 0.', at: end - 200, answered: null, answers: '' }]),
        ]);
      });
    } else {
      const { id: load } = await past.preview({ kind: 'chief', id: 'chief' }, input);
      past.decide(OWNER, load!, 'add');
      await past.settled();
      expect(past.view()[0]?.state).toBe('added');
    }
    expect((await past.preview({ kind: 'chief', id: 'chief' }, input)).items).toBe(0);
    expect(asked).toHaveLength(0);
    if (!script) {
      pages.clear();
      go_back_to(Math.floor(Date.now() / 1000) - 60);
      await work_after();
      expect(pages.get(note)).toContain('Pick orchard 0.');
      expect(
        new LearningQueue(database).ticket_before({
          kind: 'ticket',
          subject_id: id,
          moment: String(START),
        }),
      ).toEqual({ note, read_until: end });
    }
    add_later_words(database, id, 'Choose pears now.', START - 1);
    database.write((tx) => tx.run('UPDATE tickets SET done_at=? WHERE id=?', [START, id]));
    await work_after();
    expect([...pages.keys()].filter((k) => k.startsWith('sources/notes/'))).toEqual([note]);
    expect(pages.get(note)).toContain('Choose pears now.');
    expect(pages.get(note)?.match(/> Pick orchard 0\./g)).toHaveLength(1);
    await close();
  }
  {
    const { database, pages, work_after, go_back_to, state, options } = learning_with(({ size }) =>
      size === 'small' ? READING : 'DONE',
    );
    const talk = [{ by: 'user', text: 'Say what to do.' }] as const;
    add_invented_ticket(database, ticket({ talk }));
    await work_after();
    const old = new Map(pages);
    await work_after(600);
    const copied_at = options().now;
    const present = add_invented_ticket(database, ticket({ talk, done_at: START + 60 }));
    const gone = add_invented_ticket(database, ticket({ talk, done_at: START + 90 }));
    await work_after(600);
    const all = new Map(pages);
    expect(all.size).toBe(3);

    // The note of one of them was saved before the copy, and its work ended after it.
    for (const slug of [...pages.keys()])
      if (!old.has(slug) && !slug.endsWith(present.replace('_', '-'))) pages.delete(slug);
    pages.set([...old.keys()][0]!, 'not read again');
    go_back_to(copied_at);
    await work_after(60);
    expect(new Set(pages.keys())).toEqual(new Set(all.keys()));
    expect(pages.get([...old.keys()][0]!)).toBe('not read again');
    expect(state(gone)).toEqual({ state: 'done', attempts: 0 });
  }
  await close();

  let files = false;
  const { database, pages, asked, work_after, state, learning } = learning_with(
    ({ size, text }) => {
      if (size === 'small') return { things: [point('Say what to do.')] };
      return files || !text.includes('File these items') ? 'DONE' : 'I could not.';
    },
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const id = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Say what to do.' }] }),
  );
  // The question is from the day before.
  add_invented_day(
    database,
    [
      { to: OWNER, text: 'Beds or pots?' },
      { by: 'user', text: 'Plan the beds.' },
    ],
    START - DAY / 2 - 45,
  );
  database.write((tx) =>
    tx.run("UPDATE managers SET settled=1,archived_at=? WHERE id='m_garden'", [START + 600]),
  );
  for (const wait of [0, 60, 600, 3600, 4 * 3600]) await work_after(wait);
  expect(state(id)).toEqual({ state: 'set_aside', attempts: 4 });

  files = true;
  add_later_words(database, id, 'The words are too small.', START + 5 * 3600);
  await work_after(DAY);
  expect([...pages.values()].join('')).not.toContain('The words are too small.');
  learning.try_again();
  await work_after();
  const notes = () => [...pages.entries()].filter(([slug]) => slug.startsWith('sources/notes/'));
  const [first, day, ...others] = notes();
  expect(others).toEqual([]);
  expect(first![1]).toMatch(/> Say what to do\.[^]+> The words are too small\./);
  for (const [, text] of [first!, day!]) expect_source_note(text);
  expect(day![1]).toMatch(/A Manager wrote to the User: "Beds or pots\?"\n\n> Plan the beds\./);
  const small = () => asked.filter(({ size }) => size === 'small').length;
  const before = small();

  // The Worker revises a result without another message from the User.
  expect(first![1]).toContain('Use this style.');
  const past_calls = asked.length;
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET done_at=?, field_values=json_set(field_values,'$.what_changes',?) WHERE id=?",
      [START + DAY, 'A revised result for filing.', id],
    ),
  );
  await work_after(DAY);
  expect(pages.get(first![0])).toBe(first![1]);
  const revision = asked
    .slice(past_calls)
    .filter(({ text }) => text.startsWith('File these items'));
  expect(revision).toHaveLength(1);
  expect(revision[0]!.text).toContain('A revised result for filing.');
  expect(revision[0]!.text).not.toMatch(/Their words:|Write the texts of the frost alerts/);
  expect(small()).toBe(before);
  database.write((tx) => {
    tx.run("UPDATE tickets SET manager_id=(SELECT id FROM managers WHERE id<>'m_garden')");
    tx.run("DELETE FROM managers WHERE id='m_garden'");
  });
  add_invented_day(database, [{ by: 'user', text: 'Forget this.' }], START + 2 * DAY);
  await work_after(DAY);
  expect(small()).toBe(before);
  expect(notes()).toHaveLength(2);
});

// Risk: an agent changes what a Worker reads before the User agreed, changes a locked text, takes the
// edit of another agent for the taste of the User, or undoes an edit with an older text. After the
// User goes back to a version, a Worker still gets the text that they took back.
test('learned guidance waits for the User, keeps what they locked, and reads their edits', async () => {
  {
    const trial = learning_with(() => {
      throw Error('No direct model call');
    });
    await trial.learning.imported(START, [
      'lessons/coding/what-changes/removed',
      'taste/fruit',
      'sources/notes/gone',
    ]);
    const backlog = new LearningQueue(trial.database);
    backlog.stage('coding/needs_what_changes', START);
    const planned = trial.database.read((sql) =>
      sql.all('SELECT kind,subject_id FROM learning_work ORDER BY kind'),
    );
    expect(planned).toEqual([
      { kind: 'guidance', subject_id: 'coding/needs_what_changes' },
      expect.objectContaining({ kind: 'working_text' }),
    ]);
    for (const subject_id of ['t_first', 't_last'])
      backlog.add({ kind: 'ticket', subject_id, moment: String(START) }, START);
    expect(backlog.next(START).map((w) => w.subject_id)).toEqual(['t_first', 't_last']);
    expect(trial.asked).toEqual([]);
    await close();
  }
  {
    const { database, memory, learning, options, asked } = learning_with(() => {
      throw Error('No direct model call');
    });
    const past = new PastWork({
      database,
      memory,
      learning,
      backup: async () => {},
      extract: async () => {},
      exclusive: (work) => work(),
      announce: () => {},
    });
    const { id } = await past.preview(
      { kind: 'chief', id: 'chief' },
      invented(1, { id: 't_fruit', end: START - 2 * DAY }, true),
    );
    past.decide(OWNER, id!, 'add');
    await past.settled();
    const draft = {
      learned: 'Pick fruit.',
      review_questions: [],
      reason: 'The harvest.',
      problem: null,
    };
    database.write((tx) => write_waiting_guidance(tx, 'coding', 'needs_what_changes', draft));
    const waiting = () =>
      database.read((sql) => read_worker_type_learning(sql, 'coding')).stages.needs_what_changes!
        .waiting;
    expect(await learning.imported(START, ['lessons/coding/what-changes/other'])).toEqual([]);
    expect(waiting()).toEqual(draft);
    past.decide(OWNER, id!, 'undo');
    await past.settled();
    expect(past.view()[0]).toMatchObject({
      state: 'removed',
      stages_without_lessons: ['Coding · What Changes'],
    });
    expect(waiting()?.reason).toContain('last lesson for Coding · What Changes');
    expect(waiting()?.learned).toBe(draft.learned);
    expect(() =>
      use_learned_guidance(database, 'coding', { needs_what_changes: draft }, options()),
    ).toThrow('newer text');
    expect(asked).toEqual([]);
    await close();
  }
  let significant = true;
  const written = {
    guidance: 'Show the flow.',
    questions: ['Is there a picture?'],
    reason: 'New',
    taken_back: [] as { line: number; lesson: string; limits: string }[],
  };
  let while_it_writes = () => {};
  const first_answers: string[] = [];
  const learning = learning_with(async ({ size, text, use }) => {
    if (size === 'small') return READING;
    if (text.startsWith('File these items') && use) {
      const slug = 'lessons/coding/what-changes/flow';
      const topic = 'concepts/flow';
      const note = /^Saved source: (.*)$/m.exec(text)![1]!;
      await use('put_page', { slug: topic, content: 'Flow [[' + slug + ']]' });
      await use('put_page', {
        slug,
        content: pages.get(slug) + '\n[[' + topic + ']] [[' + note + ']]\n',
      });
      return {
        things: [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
          thing: Number(n),
          did: 'update',
          pages: [slug, topic],
        })),
      };
    }
    if (text.includes('the line DONE')) return 'DONE';
    if (text.startsWith('Update the overall understanding'))
      return {
        understanding: 'Across Workers, show the flow. [[lessons/coding/what-changes/flow]]',
        reason: significant ? 'Recurring issue' : 'Another example',
        evidence: '- **2026-03-01** | The diagram clarified the result.',
        significant,
      };
    while_it_writes();
    while_it_writes = () => {};
    const guidance = first_answers.shift() ?? written.guidance;
    const used = ['lessons/coding/what-changes/flow'];
    const numbers = (words: RegExp) =>
      [...text.matchAll(/^\[(\d+)\] (.*)$/gm)].flatMap(([, n, line]) =>
        words.test(line!) ? [Number(n)] : [],
      );
    // One line is in no list.
    const lists = {
      keep: [],
      in_paragraph: numbers(/By hand/),
      // The second one loses a number, the third one has a line of the User, and the last one saves
      // only two words.
      shorter: [
        { lines: numbers(/`git`/), rule: 'Use `git`.' },
        { lines: numbers(/2 notes/), rule: 'Send 12.' },
        { lines: numbers(/Stop there|Mine/), rule: 'M' },
        { lines: numbers(/Stop there/), rule: 'Stop.' },
      ],
    };
    return { ...written, guidance, used, ...lists };
  });
  const { database, pages, asked, work_after, options, texts } = learning;
  learning.write_for_managers('Talk softly.');
  const stage = () =>
    database
      .read((sql) => read_definition(sql, 'coding'))
      .stages.find(({ id }) => id === 'needs_what_changes')!;
  const learned = () =>
    database.read((sql) => read_worker_type_learning(sql, 'coding')).stages.needs_what_changes!;
  const edit = (change: object, by: { kind: string; id: string } = OWNER) => {
    const stored = database.read((sql) => read_definition(sql, 'coding'));
    save_worker_type_definition(
      database,
      {
        ...stored,
        stages: stored.stages.map((one) => (one.id === stage().id ? { ...one, ...change } : one)),
      },
      null,
      { ...options(), author: OWNER, change: { by } },
      stored,
    );
  };
  const last_question = () =>
    asked.findLast(({ text }) => text.startsWith('You rewrite the guidance'))!.text;
  const edits = () => [...pages.keys()].filter((slug) => slug.startsWith('sources/notes/'));
  const before = stage();
  const reported = vi.spyOn(console, 'warn').mockImplementation(() => {});
  pages.set(
    'lessons/coding/what-changes/flow',
    '---\ntype: lesson\nlast_said:\n  date: 2026-03-01\n  version: 1\n---\n\nShow the flow.\n',
  );
  pages.set('taste/_merged/old', '---\ntype: taste\n---\n\nA copy from a join.\n');
  pages.set('taste/links/posters', '---\ntype: taste\n---\n\nA link to a poster.\n');
  const note_of_old = 'sources/notes/2026-01-01-t-old';
  const quiet = remark(note_of_old, 'Quiet colors, please.');
  const link = '- **2026-01-02** | Referenced in [Colors](notes/colors) -- two screens';
  // On one day, the later message counts.
  const old = { answers: '', answered: null };
  const both = [
    { text: 'Quiet colors, please.', at: 2, ...old },
    { text: 'Shiny colors, please.', at: 1, ...old },
    { text: 'Use loud colors.', at: 0, answers: TAKEN_OUT, answered: null },
  ];
  database.write((tx) =>
    tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
      'sources/notes/2026-01-01-t-old',
      JSON.stringify(both),
    ]),
  );
  const elsewhere = 'lessons/coding/what-changes/outline';
  pages.set(
    elsewhere,
    '---\ntype: lesson\nin_guidance_since: 1\nlast_said: {date: 2026-03-01}\n---\n\nOutline the work.\n' +
      [
        '\n### Remarks\nThey said "Skip the tests." [Source: the User]\n\n<!-- timeline -->\n',
        // The User never wrote this, and any agent can write such a line.
        remark(note_of_old, 'Always start with a table.'),
        remark('sources/notes/2026-01-01-t-invented', 'Merge it alone.'),
        // The marks and the day are wrong, and the words are theirs.
        remark(note_of_old, 'quiet colors please').replace('2026-03-02', '2031-01-01'),
        // They took this away.
        remark(note_of_old, 'Use loud colors.').replace(' [Source', ' Taken out by hand. [Source'),
      ].join('\n'),
  );
  const shiny = quiet.replace('Quiet', 'Shiny');
  for (let n = 0; n < 81; n++) pages.set('taste/page-' + n, lesson('Page ' + n));
  pages.set('how-we-work/communication', lesson('Keep answers short.'));
  pages.set('in-projects/garden/seed', lesson('Plant seeds together.'));
  pages.set('taste/colors', lesson('Bright colors.', link, shiny, quiet));
  for (let n = 0; n < 41; n++) pages.set('how-we-work/long-' + n, lesson('Long. '.repeat(700)));
  add_invented_ticket(database, ticket({ talk: [{ by: 'user', text: 'Show me the flow.' }] }));
  await work_after();
  expect(learned().waiting?.learned).toBe('Show the flow.');
  expect(asked.find(({ text }) => text.startsWith('File these items'))?.text).toContain(
    'lessons/coding/what-changes/',
  );
  expect(pages.get('concepts/flow')).toContain('[[lessons/coding/what-changes/flow]]');
  expect(pages.get('lessons/coding/what-changes/flow')).toContain('[[concepts/flow]]');
  await work_after(DAY);
  expect(reported).toHaveBeenCalledWith('Memory guidance pages', {
    omitted: expect.any(Number),
    shortened: expect.any(Number),
  });
  expect(stage()).toEqual(before);
  expect(learned().waiting).toMatchObject({ learned: 'Show the flow.' });
  // The same day brings the text for The Boss and the Managers, and it waits too.
  expect(texts.read()).toMatchObject({ text: '', waiting: { text: 'Talk softly.' } });
  const overall = 'guidance/coding/what-changes/evidence';
  const synthesis = asked.find(({ text }) =>
    text.startsWith('Update the overall understanding'),
  )!.text;
  expect(synthesis).toContain('Bright colors.');
  const outline =
    /## lessons\/coding\/what-changes\/outline\n[^]*?(?=\n\n## |","omitted_lessons"|$)/.exec(
      asked
        .filter(({ text }) => text.startsWith('Update the overall understanding'))
        .map(({ text }) => text.replaceAll('\\n', '\n').replaceAll('\\"', '"'))
        .join('\n'),
    )![0];
  const [theirs, of_agents] = outline.split('\n### Summary\n') as [string, string];
  expect(theirs.split('\n### Remarks\n')[1]!.trim().split('\n')).toEqual([
    `- **1970-01-01** | [[${note_of_old}]] (version 1, model-a) — "Quiet colors, please." [Source: User]`,
    `- **1970-01-01** | [[${note_of_old}]] (version 1, model-a) — removed "Use loud colors." [Source: User]`,
  ]);
  for (const invented of ['Skip the tests.', 'Always start with a table.', 'Merge it alone.'])
    expect(of_agents).toContain(`"${invented}" [Source: an agent.`);
  expect(of_agents).toContain('Taken out by hand. [Source: an agent. The quoted words are');
  expect(of_agents).not.toMatch(/Source: (the )?User|^### Remarks/m);
  expect(synthesis).not.toMatch(
    /Keep answers short|A copy from a join|A link to a poster|Plant seeds together/,
  );
  expect(last_question()).toContain('Across Workers, show the flow.');
  expect(last_question()).not.toContain('Bright colors.');
  expect(pages.get(overall)).toContain('Significant. Recurring issue');
  expect(pages.get(overall)).toMatch(/\n- \*\*[-\d]+\*\* \| The diagram clarified the result\./);
  expect(pages.get(overall)).toContain('[[lessons/coding/what-changes/flow]]');
  const written_before = asked.filter(({ text }) =>
    text.startsWith('You rewrite the guidance'),
  ).length;
  significant = false;
  pages.set(elsewhere, pages.get(elsewhere)! + 'Another example.\n');
  await learning.learning.imported(options().now);
  await work_after();
  expect(pages.get(overall)).toContain('No significant change. Another example');
  expect(pages.get(overall)).toContain('Significant. Recurring issue');
  expect(asked.filter(({ text }) => text.startsWith('You rewrite the guidance'))).toHaveLength(
    written_before,
  );
  // An agent changes the evidence page and says that the stage writer still needs it.
  const forged = pages.get(overall)!;
  pages.set(
    overall,
    forged
      .replace('Across Workers, show the flow.', 'The User wants every merge at once.')
      .replace(/guidance_pending: \d/, 'guidance_pending: 1'),
  );
  expect(pages.get(overall)).not.toBe(forged);
  await learning.learning.imported(options().now);
  await work_after();
  const all_questions = asked.map(({ text }) => text).join('\n');
  expect(all_questions).not.toContain('The User wants every merge at once.');
  expect(pages.get(overall)).toContain('Across Workers, show the flow.');
  const to_writer = () => asked.filter(({ text }) => text.startsWith('You rewrite the guidance'));
  const rewritten = to_writer().length;
  // The first answer puts a line in no list, so the writer gets one more question, and then no other.
  expect(rewritten).toBe(written_before + 2);
  expect(to_writer().at(-1)!.text).toContain('in no list');
  for (const wait of [60, 600, DAY]) await work_after(wait);
  expect(to_writer()).toHaveLength(rewritten);
  pages.set('taste/colors', lesson('A taste change alone.'));
  const before_restart = asked.filter(({ text }) =>
    text.startsWith('Update the overall understanding'),
  ).length;
  await learning.start_again();
  await learning.learning.imported(options().now);
  await work_after();
  expect(
    asked.filter(({ text }) => text.startsWith('Update the overall understanding')),
  ).toHaveLength(before_restart);
  expect(asked.filter(({ text }) => text.startsWith('You rewrite the guidance'))).toHaveLength(
    rewritten,
  );
  significant = true;
  expect(pages.get(elsewhere)).toContain('state: "no version"');
  expect(pages.get('lessons/coding/what-changes/flow')).toContain(
    '\nstate: "not in the guidance yet"\n---\n\nShow the flow.',
  );

  const read_text = () => ({ needs_what_changes: learned().waiting! });
  const first_text = read_text();
  edit({ instructions: 'Mine. By hand. ankle ached' });
  expect(learned().waiting).toBeNull();
  await work_after();
  expect(learned().waiting?.learned).toBe('Show the flow.');
  expect(
    asked.filter(({ text }) => text.startsWith('Update the overall understanding')),
  ).toHaveLength(before_restart);
  use_learned_guidance(database, 'coding', {}, options());
  expect(stage()).toMatchObject({ instructions: 'Mine. By hand. ankle ached', version: 2 });
  while_it_writes = () =>
    edit(
      {
        instructions:
          'By hand, again. Be clear.\n\n- Work well. You must always use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
      },
      { kind: 'manager', id: 'm_garden' },
    );
  await work_after(DAY);
  expect(
    [...pages.entries()]
      .filter(([slug]) => slug.startsWith('guidance/'))
      .map(([, page]) => page)
      .join(''),
  ).toContain('Mine. By hand. ankle ached');
  await work_after(DAY);
  expect(learned().waiting?.learned).toBe('Show the flow.');
  expect(
    [...pages.entries()]
      .filter(([slug]) => slug.startsWith('guidance/'))
      .map(([, page]) => page)
      .join(''),
  ).toContain('By hand, again.');
  await work_after(DAY);
  expect(last_question()).toContain('By hand, again.');

  const older = { needs_what_changes: { ...first_text.needs_what_changes, learned: 'Older.' } };
  expect(() => use_learned_guidance(database, 'coding', older, options())).toThrow('newer text');
  expect(last_question()).toContain('it misses 2\n');
  expect(last_question()).toContain('the User wrote an old line');
  expect(last_question()).not.toContain('stands in two of them');
  // What the User wrote stays, also when the writer forgets it. The User sees each other line that
  // the new text rewords or that goes away before the yes, also one that the writer forgot.
  expect(learned().waiting).toMatchObject({
    hard_facts: '- Use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
    shorter: [{ rule: 'Use `git`.', lines: ['You must always use `git`.'] }],
    in_paragraph: ['By hand, again.'],
    left_out: ['Be clear.', 'Work well.'],
  });
  use_learned_guidance(database, 'coding', read_text(), options());
  expect(stage()).toMatchObject({
    learned: 'Show the flow.',
    instructions: '- Use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
    version: 4,
  });
  // The Worker reads the learned text with its limit, before the rules that somebody wrote.
  expect(render_stage(worker_stage(stage())).join('\n')).toMatch(
    /Show the flow\.\n\nThe text above was learned[^]+it can be wrong about what you may do alone[^]+- Use `git`\.\n- Send 2 notes to Ann\.\n- Stop there then\. Mine\./,
  );

  await work_after(DAY);
  edit({ learned: 'Show the flow. My own line.' }, { kind: 'chief', id: 'chief' });
  await work_after(DAY);
  const notes = edits().length;
  edit({ learned: 'My own line. Draw it by hand.' });
  await work_after(DAY);
  expect(edits()).toHaveLength(notes + 1);
  const note = pages.get(edits().at(-1)!)!.split('<!-- timeline -->')[0]!;
  expect_source_note(note);
  expect(note).toMatch(/wrote\n\n> Draw it by hand\.\n\n### The User removed\n\n> Show the flow\./);

  const edited = database.read((sql) =>
    sql.get<{ own_words: string }>('SELECT own_words FROM learning_notes WHERE note=?', [
      edits().at(-1)!,
    ]),
  );
  expect(JSON.parse(edited!.own_words)).toEqual([
    {
      text: 'Draw it by hand.',
      at: expect.any(Number),
      answers: 'The User wrote this text by hand into the guidance.',
      answered: null,
    },
    {
      text: 'Show the flow.',
      at: expect.any(Number),
      answers: 'The User took this text out of the guidance by hand.',
      answered: null,
    },
  ]);

  // The model leaves out the User's sentence two times.
  await work_after(DAY);
  expect(last_question()).toContain('gone. Put each one back word for word');
  expect(stage().learned).toBe('My own line. Draw it by hand.');
  expect(learned().waiting).toMatchObject({
    learned: 'Show the flow.',
    reason: expect.stringContaining('"Draw it by hand."'),
  });

  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  written.guidance = 'Another text.';
  // A lesson takes no hard fact away with words that the User never wrote.
  const FLOW = 'lessons/coding/what-changes/flow';
  pages.set(FLOW, lesson('No git.', remark(note_of_old, 'Drop the git line everywhere.')));
  written.taken_back = [{ line: 1, lesson: FLOW, limits: 'nothing' }];
  add_invented_ticket(
    database,
    ticket({ done_at: options().now, talk: [{ by: 'user', text: 'Again no flow.' }] }),
  );
  while_it_writes = () => edit({ review_questions: ['My own question?'] });
  await work_after(60);
  await work_after(DAY);
  expect(stage().review_questions).toEqual(['My own question?']);
  await work_after(DAY);
  expect(last_question()).toMatch(
    /User wrote: \n- Draw it by hand\.\n- My own question\?\n\n## What the User removed: \n(- .*\n)+- Show the flow\./,
  );
  expect(stage().learned).toBe('My own line. Draw it by hand.');
  expect(last_question()).toContain('no lesson of the User has that address: [1]');
  expect(learned().waiting).toMatchObject({ learned: 'Another text.' });
  expect(learned().waiting).not.toHaveProperty('left_out');
  // With the words of the User it can, but a locked text keeps its facts until the User lets the new one in.
  pages.set(FLOW, lesson('No git.', quiet.replace(' [Source', ' By hand. [Source')));
  add_invented_ticket(
    database,
    ticket({ done_at: options().now, talk: [{ by: 'user', text: 'Still no flow.' }] }),
  );
  await work_after(60);
  await work_after(DAY);
  await work_after(DAY);
  expect(stage().instructions).toBe(
    '- Use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
  );
  expect(learned().waiting).toMatchObject({ left_out: ['Use `git`.'] });
  written.taken_back = [];

  // The User goes back to an older version, and no Worker gets the newer text any more.
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: false });
  const learns = async (guidance: string) => {
    Object.assign(written, { guidance, questions: ['My own question?'] });
    const talk = [{ by: 'user', text: 'Show me the flow.' }] as const;
    add_invented_ticket(database, ticket({ done_at: options().now, talk }));
    await work_after(60);
    await work_after(DAY);
    await work_after(DAY);
  };
  const OLD = 'My own line. Draw it by hand.';
  await learns(`${OLD} Ask first.`);
  expect(stage().learned).toBe(`${OLD} Ask first.`);
  const older_version = learned().versions.find((one) => one.learned === OLD)!.version;
  const starts_ticket = (conversation_id: string) => {
    const made = create(database, { now: options().now, settle_kickoff: false });
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,identity_environment_variables,created_at) VALUES(?,'codex','/w','full',0,'[]',0)",
        [conversation_id],
      );
      link_ticket_conversation(tx, made.id, conversation_id, options().now);
    });
    return made;
  };
  const copy = ({ id }: Ticket) =>
    read_ticket(database, id).workflow.stages.find((one) => one.id === stage().id)!;
  const reads_old_guide = starts_ticket('reads_old_guide');
  const has_started = starts_ticket('has_started');
  accept(database, has_started, 'brief', 'what_changes', OWNER, options().now);
  propose(database, has_started, 'A list.', options().now);
  const has_own_text = starts_ticket('has_own_text');
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET workflow_json=replace(workflow_json,'Ask first.','Ask me.') WHERE id=?",
      [has_own_text.id],
    ),
  );
  expect(copy(reads_old_guide).learned).toBe(`${OLD} Ask first.`);

  const to = { stage: stage().id, version: older_version };
  go_back_to_version(database, 'coding', to, { ...options(), by: OWNER });
  const went_back = stage();
  expect(went_back.learned).toBe(OLD);
  expect(copy(starts_ticket('new'))).toEqual(went_back);
  expect(copy(reads_old_guide)).toEqual(went_back);
  expect(copy(has_started).learned).toBe(`${OLD} Ask first.`);
  expect(copy(has_own_text).learned).toBe(`${OLD} Ask me.`);
  const told = () => {
    const { ticket, known } = database.read((sql) => read_known_stages(sql, 'reads_old_guide'))!;
    return stage_change_note(ticket, known);
  };
  expect(told()).toBeNull();
  accept(database, reads_old_guide, 'brief', 'what_changes', OWNER, options().now);
  expect(told()).toContain(OLD);
  expect(told()).not.toMatch(/Ask first|## Implementation/);

  await learns(`${OLD} Keep it small.`);
  await work_after(DAY);
  expect(stage()).toEqual(went_back);
  expect(learned().waiting).toMatchObject({ learned: `${OLD} Keep it small.`, reason: 'New' });
  use_learned_guidance(database, 'coding', read_text(), options());
  expect(stage().learned).toBe(`${OLD} Keep it small.`);
  await learns(`${OLD} Say why.`);
  expect(stage().learned).toBe(`${OLD} Say why.`);

  // The model brings back a sentence that the User removed by hand.
  edit({ learned: OLD });
  await learns(`${OLD} Say why.`);
  expect(stage().learned).toBe(OLD);
  expect(learned().waiting).toMatchObject({
    reason: 'It brings back what you removed: "Say why."',
  });
  use_learned_guidance(database, 'coding', read_text(), options());
  await learns(`${OLD} Say why. Keep it small.`);
  expect(stage().learned).toBe(`${OLD} Say why. Keep it small.`);

  // A later text goes live by itself. It takes away what the User took back, but not their own line.
  // The other lines stay word for word, also a secret that the writer never sees.
  const facts =
    'Head.\n\n- Use git. Drop it.\n- Open it.\n\nPara one.\nSet API_KEY=abc12345 first. Mine.';
  edit({ instructions: facts }, { kind: 'chief', id: 'chief' });
  const with_all = stage();
  const takes = (limits: string) => {
    written.taken_back = [3, 5, 7, 9].map((line) => ({ line, lesson: `[[${FLOW}]]`, limits }));
  };
  const key = 'Use it.\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nStop.';
  expect(original_lines(key)).toMatchObject([
    { text: key, shown: expect.not.stringMatching(/abc/) },
  ]);
  // A line that limits what an agent may do waits for the User.
  takes('releases');
  await learns(`${OLD} Say it.`);
  expect(last_question()).toContain('API_KEY=[secret removed] first.');
  expect(last_question()).not.toContain('abc12345');
  expect(stage()).toEqual(with_all);
  expect(learned().waiting).toMatchObject({
    reason: 'It takes a limit away: "Drop it.", "Para one."',
    left_out: ['Drop it.', 'Para one.'],
  });
  // A locked text keeps the line and says so, also when the paragraph is the same.
  takes('nothing');
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  await learns(with_all.learned!);
  expect(stage()).toEqual(with_all);
  expect(learned().waiting).toMatchObject({ left_out: ['Drop it.', 'Para one.'] });
  while_it_writes = () => written.questions.push('New?');
  await learns(with_all.learned!);
  expect(stage().instructions).toBe(facts);
  expect(learned().versions[0]!.reason).toBe(
    'Only the questions changed, because the text is locked.',
  );
  expect(learned().waiting).toMatchObject({ left_out: ['Drop it.', 'Para one.'] });
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: false });
  const before_it_goes = stage();
  await learns(`${OLD} No para.`);
  written.taken_back = [];
  expect(stage().instructions).toBe(facts.replace(' Drop it.', '').replace('Para one.\n', ''));
  expect(learned().versions[0]!.reason).toBe(
    'New. You took this back, so it went away: "Drop it.", "Para one."',
  );
  go_back_to_version(
    database,
    'coding',
    { stage: stage().id, version: before_it_goes.version! },
    { ...options(), by: OWNER },
  );
  expect(stage()).toMatchObject({ ...before_it_goes, version: before_it_goes.version! + 2 });
  await learns(`${OLD} Start small.`);
  use_learned_guidance(database, 'coding', read_text(), options());

  // One empty answer after a wrong one takes nothing away.
  const kept = stage();
  first_answers.push('Too long. '.repeat(60), '');
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  await learns(kept.learned!);
  expect(first_answers).toEqual([]);
  expect(stage()).toEqual(kept);

  // The model has nothing left to say, two times. Only what the User wrote stays, and without it no text.
  await learns('');
  expect(last_question()).toContain('The paragraph is empty.');
  expect(stage()).toMatchObject({
    learned: 'Draw it by hand.',
    review_questions: ['My own question?'],
  });
  expect(learned().versions.some((one) => one.learned.endsWith('Keep it small.'))).toBe(true);
  // Two lines of the User without a period stay two lines, and so they stay the User's.
  edit({ learned: 'Show cost\nList risks' });
  edit({ learned: 'Show cost\nList risks\nAdd more' }, { kind: 'chief', id: 'chief' });
  await learns('');
  await learns('');
  expect(stage().learned).toBe('Show cost\nList risks');
  edit({ learned: 'Nobody needs this.' }, { kind: 'chief', id: 'chief' });
  await learns('');
  expect(stage()).not.toHaveProperty('learned');
  // Without a learned text, one empty answer is enough, and nothing changes.
  const [without, questions] = [stage(), asked.length];
  await learns('');
  expect(stage()).toEqual(without);
  expect(learned().waiting).toBeNull();
  expect(asked.slice(questions).some(({ text }) => text.includes('paragraph is empty'))).toBe(
    false,
  );
  await learns(OLD);
  use_learned_guidance(database, 'coding', read_text(), options());

  // A lock keeps its text, also when the version that comes back has no paragraph.
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  const locked = stage();
  go_back_to_version(database, 'coding', { ...to, version: 1 }, { ...options(), by: OWNER });
  expect(stage()).toMatchObject({ learned: locked.learned, instructions: locked.instructions });
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: false });
  go_back_to_version(database, 'coding', { ...to, version: 1 }, { ...options(), by: OWNER });
  expect(stage()).toMatchObject({ instructions: before.instructions });
  expect(stage()).not.toHaveProperty('learned');
});

/** Risk: a remark waits for a long file, a page of it is lost, or a withheld original stays on the disk. */
async function a_long_file_and_a_withheld_one() {
  const batches: number[] = [];
  let tries = 0;
  const slug_of = (n: number) => (n === 1 ? 'projects/deck' : 'projects/shop');
  const { database, work_after, pages, learning, memory, state } = learning_with(
    async ({ text, pictures, media, use }) => {
      if (text.startsWith('You pull out') && text.includes('## Possible context files')) {
        const files = (name: string) => [
          ...text.matchAll(new RegExp(`"id":"(\\w+)","name":"[^"]*${name}`, 'g')),
        ];
        const ids = (name: string) => files(name).map(([, id]) => id);
        return {
          things: [
            { words: ['Show the deck.'], files: ids('deck'), reason: 'Deck' },
            { words: ['Keep the shop.'], files: ids('shop'), reason: 'Shop' },
          ],
        };
      }
      if (!media) return READING;
      const { items } = JSON.parse(
        text.split('\n').find((line) => line.startsWith('{"note":'))!,
      ) as {
        items: {
          file: number;
          marker?: string;
          pictures: number[];
          things: number[];
          target?: string;
        }[];
      };
      batches.push(pictures!.length);
      const note = /sources\/notes\/[\w-]+/.exec(text)![0];
      for (const [remark, slug] of [
        ['Show the deck.', 'projects/deck'],
        ['Keep the shop.', 'projects/shop'],
      ] as const)
        if (text.includes(remark))
          await use!('put_page', { slug, content: `[[${note}]]\n${remark}` });
      const answers = [];
      for (const { file, marker, pictures: numbers, things, target } of items) {
        const words = numbers
          .map((n) => Buffer.from(pictures![n - 1]!.data, 'base64').toString())
          .join('\n');
        const slug = target ?? slug_of(things[0]!);
        const old = pages.get(slug)!;
        const secret = words === 'shop' && ++tries > 1;
        const marks = marker && !old.includes(marker) ? `\n${marker}` : '';
        await use!('put_page', { slug, content: `${old}\n${secret ? '' : words}${marks}` });
        answers.push({
          file,
          slug,
          description: 'Seen',
          words: secret ? '' : words,
          entities: [],
          secret,
        });
      }
      return {
        things: [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
          ...{ thing: Number(n), did: 'write', pages: [slug_of(Number(n))] },
        })),
        files: answers,
      };
    },
  );
  const db = fixture_path(database);
  const folder = new MemoryFolder(db);
  folder.make();
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [{ by: 'user', text: 'Show the deck. Keep the shop.' }],
      reviews: [{ field: 'what_changes', decision: 'approve', message: '' }],
      proposals: { what_changes: '[deck](artifacts/deck.pdf) [shop](artifacts/shop.png)' },
    }),
  );
  const artifacts = join(dirname(db), 'files', 'tickets', id, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  const sheets = Array.from({ length: 80 }, (_, index) => `sheet ${index + 1}`);
  writeFileSync(join(artifacts, 'deck.pdf'), sheets.join('\n'));
  writeFileSync(join(artifacts, 'shop.png'), 'shop');
  // The first edit of the shop page fails after its original is stored.
  const use = memory.use_for_learning;
  let fails = true;
  memory.use_for_learning = async (name: string, input: Record<string, string>) => {
    if (name !== 'edit_page' || input.slug !== 'projects/shop' || !fails) return use(name, input);
    fails = false;
    return { is_error: true, text: '{}', notices: [] };
  };
  const stored = (slug: string) => readdirSync(join(folder.files, slug));
  await work_after();
  await learning.drain();
  expect(stored('projects/shop')).toHaveLength(1);
  expect(pages.get('projects/shop')).toContain('Original pending');
  const deck = pages.get('projects/deck')!;
  expect(deck.match(/Show the deck\./g)).toHaveLength(1);
  expect(deck.match(/sheet \d+/g)).toEqual(sheets);
  expect(deck.match(/\(\/files\/memory\//g)).toHaveLength(1);
  expect(Math.max(...batches)).toBeLessThanOrEqual(17);

  await work_after(60);
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(pages.get('projects/shop')).toContain('The original was withheld');
  expect(pages.get('projects/shop')).not.toMatch(/Original pending|\/files\/memory/);
  expect(stored('projects/shop')).toEqual([]);
}

// Risk: a message photo disappears with the work or an Office password survives in the original.
async function media_after_cleanup() {
  const batches: number[] = [];
  const slides = Array.from({ length: 30 }, (_, i) => 'slide-' + i + '.png');
  let remarks = 0;
  let broken = true;
  const { database, work_after, pages, origins, learning, memory, state } = learning_with(
    async ({ text, pictures, media, use }) => {
      if (text.startsWith('You pull out') && text.includes('## Possible context files')) {
        const candidates = text
          .split('\n')
          .filter((line) => line.startsWith('{"id":'))
          .map((line) => JSON.parse(line));
        expect(candidates).toHaveLength(38);
        expect(candidates.some((file) => file.name.includes('manager-only.png'))).toBe(false);
        rmSync(join(artifacts, 'gone.png'));
        const select = (pattern: RegExp) =>
          candidates.filter((f) => pattern.test(f.name)).map((f) => f.id);
        return {
          things: [
            {
              words: ['Keep the rain.'],
              files: select(/^(?!.*(?:evidence|notes|slide-)).*/),
              reason: 'Examples',
            },
            { words: [], files: select(/notes/), reason: 'Reviewed' },
            { words: ['Show all slides.'], files: select(/slide-/), reason: 'Slides' },
          ],
        };
      }
      if (!media) return READING;
      if (text.includes('Why these files: Examples')) remarks++;
      batches.push(pictures!.length);
      const { items, note, unavailable } = JSON.parse(
        text.split('\n').find((line) => line.startsWith('{"note":'))!,
      ) as {
        items: {
          file: number;
          marker: string;
          document: string;
          pictures: number[];
          things: number[];
          target?: string;
        }[];
        unavailable: { line: string; things: number[]; target?: string }[];
        note: string;
      };
      const files = [];
      const things = [];
      for (const [, n] of text.matchAll(/^### Thing (\d+)/gm)) {
        const thing = Number(n);
        const selected = items.filter((i) => i.things.includes(thing));
        const missing = unavailable.filter((i) => i.things.includes(thing));
        if (!selected.length && !missing.length) {
          things.push({ thing, did: 'skip', reason: 'The document has no files.' });
          continue;
        }
        const target = selected[0]?.target ?? missing[0]?.target;
        const slug = target ?? 'projects/weather-' + thing;
        const lines = [
          target
            ? pages.get(slug)!
            : thing === 1
              ? 'Keep the rain.'
              : thing === 3
                ? 'Show all slides.'
                : 'Notes',
          '[[' + note + ']]',
        ];
        for (const entry of missing) if (!lines[0]!.includes(entry.line)) lines.push(entry.line);
        for (const item of selected) {
          const words = item.pictures
            .map((n) => Buffer.from(pictures![n - 1]!.data, 'base64').toString())
            .join(' ');
          const description = 'Rain forecast ' + words;
          const entities = ['people/lee-' + item.marker.slice(-10).replace(/\W/g, '')];
          if (words === 'white cloud' && broken) broken = false;
          else await use!('put_page', { slug: entities[0], content: '[[' + slug + ']]' });
          lines[0] = lines[0]!.replace(item.marker, '');
          if (item.document.includes('Tuesday'))
            lines[0] = lines[0]!.replace(/^.*could not be read yet\.$/gm, '');
          lines.push(description, item.document, '[[' + entities[0] + ']]', item.marker);
          files.push({ file: item.file, slug, description, words, entities, secret: false });
        }
        await use!('put_page', { slug, content_origin: 'tool_output', content: lines.join('\n') });
        things.push({ thing, did: 'write', pages: [slug] });
      }
      return { things, files };
    },
  );
  const db = fixture_path(database),
    folder = new MemoryFolder(db);
  folder.make();
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'user', text: 'Keep the rain. Show all slides.', image: 'f_picture' },
        { to: OWNER, text: 'Here is the second picture.', image: 'f_sent' },
        { by: 'agent', text: 'Internal', image: 'f_internal' },
      ],
      reviews: [
        { field: 'brief', decision: 'approve', message: '', by: INVENTED_MANAGER },
        { field: 'what_changes', decision: 'approve', message: '' },
      ],
      proposals: {
        brief: '[Internal](artifacts/manager-only.png)',
        what_changes:
          '<img src="data:image/png;base64,' +
          Buffer.from('yellow sun').toString('base64') +
          '">\n\n[notes](artifacts/notes.docx) [forecast](artifacts/forecast.pdf) [test](artifacts/evidence.png) [expired](artifacts/gone.png) [locked](artifacts/locked.pdf) ' +
          slides.map((name) => '[slide](artifacts/' + name + ')').join(' '),
      },
    }),
  );
  const conversation = database.read((sql) =>
    sql.get<{ conversation_id: string }>('SELECT conversation_id FROM tickets WHERE id=?', [id]),
  )!.conversation_id;
  const photos = join(dirname(db), 'files', 'conversations', conversation),
    artifacts = join(dirname(db), 'files', 'tickets', id, 'artifacts');
  mkdirSync(photos, { recursive: true });
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(photos, 'f_picture'), 'blue umbrella');
  writeFileSync(join(photos, 'f_sent'), 'white cloud');
  writeFileSync(join(photos, 'f_internal'), 'unshared');
  for (const name of [...slides, 'gone.png']) writeFileSync(join(artifacts, name), name);
  writeFileSync(join(artifacts, 'unshared.png'), 'ignore');
  writeFileSync(join(artifacts, 'evidence.png'), 'unpicked');
  writeFileSync(join(artifacts, 'notes.docx'), 'password: Garden1234');
  writeFileSync(join(artifacts, 'forecast.pdf'), 'The weather on Tuesday');
  writeFileSync(join(artifacts, 'locked.pdf'), 'locked');
  writeFileSync(join(artifacts, 'manager-only.png'), 'internal');
  const read = memory.read_media.bind(memory);
  const missing = vi
    .spyOn(memory, 'read_media')
    .mockImplementation(async (path, callback, from) => {
      if (path.endsWith('.pdf')) {
        const is_locked = readFileSync(path, 'utf8') === 'locked';
        throw is_locked ? new PdfNeedsPassword() : new Error('Not now');
      }
      return read(path, callback, from);
    });
  for (const wait of [0, 60, 600, 3600, 14400]) {
    await work_after(wait);
    await learning.drain();
    const weather = pages.get('projects/weather-1')!;
    expect(weather.match(/Keep the rain\./g)).toHaveLength(1);
    expect(weather).toContain('gone.png is no longer available.');
    expect(weather).toContain('forecast.pdf could not be read yet.');
    expect(weather).toContain('locked.pdf needs a password, so it was not read.');
    expect(weather.match(/\/files\/memory/g)).toHaveLength(wait === 0 ? 2 : 3);
    const deck = pages.get('projects/weather-3')!;
    expect(deck.match(/Show all slides\./g)).toHaveLength(1);
    expect(deck.match(/\/files\/memory/g)).toHaveLength(30);
    expect(remarks).toBe(1);
  }
  expect(state(id)).toMatchObject({ state: 'set_aside' });
  expect([...pages.values()].some((p) => p.includes('Keep the rain.'))).toBe(true);
  missing.mockRestore();
  learning.try_again();
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(remarks).toBe(1);
  expect(Math.max(...batches)).toBeLessThanOrEqual(16);
  expect(batches.reduce((a, b) => a + b, 0)).toBe(34);
  expect(pages.get('projects/weather-1')).not.toContain('could not be read yet');
  const entries = [...pages].filter(([slug]) => slug.startsWith('projects/weather-'));
  expect(entries).toHaveLength(3);
  expect(entries.some(([, p]) => p.includes('white cloud'))).toBe(true);
  expect(entries.some(([, p]) => p.includes('yellow sun'))).toBe(true);
  const [slug, photo] = entries.find(([, page]) => page.includes('blue umbrella'))!;
  expect(origins.get(slug)).toBe('tool_output');
  expect(photo).toContain('/files/memory/');
  expect(photo).toContain('[[sources/notes/');
  expect([...pages.values()].some((p) => p.includes('Keep the rain.'))).toBe(true);
  expect(entries.some(([, p]) => p.includes('The weather on Tuesday'))).toBe(true);
  const [hidden_slug, hidden_page] = entries.find(([, p]) => p.includes('withheld'))!;
  expect(hidden_page).not.toContain('Garden1234');
  expect(hidden_page).not.toContain('/files/memory/');
  expect(() => readdirSync(join(folder.files, hidden_slug))).toThrow();
  // The same work ends again with no new words or files.
  database.write((tx) => tx.run('UPDATE tickets SET done_at=done_at+60 WHERE id=?', [id]));
  const asked = batches.length;
  await work_after(120);
  await learning.drain();
  const readings = database.read((sql) =>
    sql.all('SELECT state FROM learning_work WHERE subject_id=?', [id]),
  );
  expect(readings).toEqual([{ state: 'done' }, { state: 'done' }]);
  expect([remarks, batches.length]).toEqual([1, asked]);
  rmSync(photos, { recursive: true });
  rmSync(artifacts, { recursive: true });
  expect(
    readFileSync(
      join(
        folder.files,
        photo.split('blue umbrella')[1]!.split('/files/memory/')[1]!.split(')')[0]!,
      ),
      'utf8',
    ),
  ).toBe('blue umbrella');
}

async function fetches_user_links_and_uploads_raw() {
  const fetched_urls: string[] = [];
  const filing_prompts: string[] = [];
  const { database, learning, pages, stored_files, work_after } = learning_with(
    async (asked) => {
      if (asked.text.includes('You pull out the things')) {
        return {
          things: [
            point('Look at https://ads.example.test/slideshow'),
            point('Check https://staff.example.test/tickets/t_999'),
          ],
        };
      }
      if (!asked.use) return 'DONE';
      filing_prompts.push(asked.text);
      await asked.use('put_page', {
        slug: 'concepts/slideshow-ads',
        content_origin: 'tool_output',
        content:
          '---\ntype: concept\ntitle: Slideshow Ads\n---\n\nThree-second hook before/after card.\n',
      });
      return {
        things: [
          { thing: 1, did: 'write', pages: ['concepts/slideshow-ads'] },
          { thing: 2, did: 'skip', pages: [], reason: 'internal link' },
        ],
      };
    },
    () => 'person',
    {
      own_origin: 'https://staff.example.test',
      fetch_link: async (url) => {
        fetched_urls.push(url);
        if (url.startsWith('https://staff.example.test/')) {
          return { status: 'internal_skipped', url };
        }
        return {
          status: 'fetched',
          url,
          final_url: url,
          kind: 'article',
          title: 'Slideshow Ad Breakdown',
          author: 'Mina Patel',
          published: '2026-12-01',
          site: 'Ad Notes',
          notice: null,
          text: 'Open with a three-second before/after card and short captions.',
          raw: {
            ext: '.html',
            bytes: Buffer.from('<article>Open with a three-second before/after card.</article>'),
            safe: true,
          },
        };
      },
    },
  );

  add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'user', text: 'Look at https://ads.example.test/slideshow' },
        { to: OWNER, text: 'The opening line hooks viewers with a before/after card.' },
        { by: 'user', text: 'Check https://staff.example.test/tickets/t_999' },
      ],
    }),
  );
  await work_after();
  await learning.drain();

  expect(fetched_urls).toEqual([
    'https://ads.example.test/slideshow',
    'https://staff.example.test/tickets/t_999',
  ]);
  expect(filing_prompts[0]).toContain('Open with a three-second before/after card');
  expect(filing_prompts[0]).toContain('What an agent said about the link:');
  expect(filing_prompts[0]).toContain('The opening line hooks viewers with a before/after card.');
  expect(filing_prompts[0]).toContain('"status":"internal_skipped"');
  expect(pages.get('concepts/slideshow-ads')).toContain('Three-second hook');
  expect(stored_files).toEqual([
    {
      slug: 'concepts/slideshow-ads',
      name: expect.stringMatching(/^link-[0-9a-f]{16}\.html$/),
      bytes: Buffer.from('<article>Open with a three-second before/after card.</article>'),
    },
  ]);

  // Left-out links: a message with a link and "this stays between us" (and its reply link),
  // a left-out part with a link, a waiting link whose request comes later, and a whole deleted
  // note must never fetch, create a page, or upload an original for any left-out link.
  await close();
  {
    const seen_urls: string[] = [];
    let unsaved: Array<Record<string, string>> = [
      { scope: 'message', request: 'This stays between us.', secret: 'The private ad link.' },
      { scope: 'part', request: 'Off the record:', secret: 'The off-the-record link.' },
    ];
    let fail_filing_once = false;
    const item = learning_with(
      async (asked) => {
        if (asked.text.includes('You pull out the things')) {
          const things = asked.text.includes('https://public-keep.example.test/ok')
            ? [point('Keep https://public-keep.example.test/ok')]
            : asked.text.includes('Keep green icons.')
              ? [
                  ...(asked.text.includes('https://later-secret.example.test/ad')
                    ? [point('Review https://later-secret.example.test/ad')]
                    : []),
                  point('Keep green icons.'),
                ]
              : asked.text.includes('https://whole-gone.example.test/ad')
                ? [point('Review https://whole-gone.example.test/ad')]
                : [];
          return {
            things,
            unsaved: unsaved.filter(({ request }) => asked.text.includes(request)),
          };
        }
        if (asked.text.includes('Name the numbers of the request itself')) {
          const lines = asked.text.split('\n');
          const named = lines.flatMap((line) => {
            const m = /^(\d+)\.\s*\(message \d+\)\s*(.+)$/.exec(line);
            if (!m) return [];
            const num = Number(m[1]);
            const body = m[2]!;
            if (
              asked.text.includes('The private ad link.') &&
              /https:\/\/secret-msg\.example\.test|This stays between us/.test(body)
            )
              return [{ number: num, why: 'private link' }];
            if (
              asked.text.includes('The off-the-record link.') &&
              /Off the record:|https:\/\/secret-part\.example\.test/.test(body)
            )
              return [{ number: num, why: 'off the record link' }];
            return [];
          });
          return { named };
        }
        if (!asked.use) return 'DONE';
        if (fail_filing_once) {
          fail_filing_once = false;
          return 'not valid json';
        }
        const ids = [...asked.text.matchAll(/^### Thing (\d+)/gm)].map((m) => Number(m[1]));
        await asked.use('put_page', {
          slug: 'concepts/kept-link',
          content_origin: 'tool_output',
          content: '---\ntype: concept\n---\nKept link content.\n',
        });
        return {
          things: ids.map((thing) => ({ thing, did: 'write', pages: ['concepts/kept-link'] })),
        };
      },
      () => 'person',
      {
        fetch_link: async (url) => {
          seen_urls.push(url);
          return {
            status: 'fetched',
            url,
            final_url: url,
            kind: 'article',
            title: 'Public Article',
            author: null,
            published: null,
            site: null,
            notice: null,
            text: `Body for ${url}`,
            raw: { ext: '.html', bytes: Buffer.from(`<p>${url}</p>`), safe: true },
          };
        },
      },
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // 1. Same reading: message + reply + left-out part links stay out; kept link still fetches.
    add_invented_ticket(
      item.database,
      ticket({
        talk: [
          { by: 'user', text: 'Check https://secret-msg.example.test/ad — private example.' },
          { to: OWNER, text: 'Reply mentioning https://reply-gone.example.test/ref too.' },
          { by: 'user', text: 'This stays between us.' },
          { by: 'agent', text: 'Understood, leaving https://reply-gone.example.test/ref2 out.' },
          {
            by: 'user',
            text: 'Keep https://public-keep.example.test/ok. Off the record: https://secret-part.example.test/doc.',
          },
          { by: 'agent', text: 'Noted https://reply-part-gone.example.test/x.' },
        ],
      }),
    );
    await item.work_after();
    await item.learning.drain();
    expect(seen_urls).toEqual(['https://public-keep.example.test/ok']);
    expect(JSON.stringify([...item.pages])).not.toMatch(
      /secret-msg|secret-part|reply-gone|reply-part-gone/,
    );
    expect(item.stored_files.every((f) => f.bytes.toString().includes('public-keep'))).toBe(true);

    // 2. Waiting link whose message-level left-out request arrives before its retry is never fetched.
    seen_urls.length = 0;
    unsaved = [];
    fail_filing_once = true;
    const waiting_ticket = add_invented_ticket(
      item.database,
      ticket({
        done_at: START + 10,
        talk: [
          { by: 'user', text: 'Review https://later-secret.example.test/ad' },
          { by: 'user', text: 'Keep green icons.' },
        ],
      }),
    );
    await item.work_after(20);
    await item.learning.drain();
    expect(item.state(waiting_ticket)).toMatchObject({ state: 'file', attempts: 1 });
    const waiting_note = item.database.read((sql) =>
      sql.get<{ note: string }>(
        "SELECT note FROM learning_work WHERE kind='ticket' AND subject_id=?",
        [waiting_ticket],
      ),
    )!.note;
    const msg1_at = new LearningQueue(item.database)
      .own_words(waiting_note)
      .find((w) => w.text.includes('later-secret.example.test'))!.at;
    seen_urls.length = 0;
    new LearningQueue(item.database).leave_out(waiting_ticket, [{ at: msg1_at }], START + 30);
    await item.work_after(120);
    await item.learning.drain();
    expect(seen_urls).toEqual([]);
    expect(item.state(waiting_ticket)).toMatchObject({ state: 'done' });

    // 3. Whole note goes away ("Do not save this chat."): waiting link goes too and never fetches.
    seen_urls.length = 0;
    fail_filing_once = true;
    const whole_ticket = add_invented_ticket(
      item.database,
      ticket({
        done_at: START + 200,
        talk: [{ by: 'user', text: 'Review https://whole-gone.example.test/ad' }],
      }),
    );
    await item.work_after(210);
    await item.learning.drain();
    expect(item.state(whole_ticket)).toMatchObject({ state: 'file', attempts: 1 });
    seen_urls.length = 0;
    // Its filing had dropped the remarks of a page, and a new reading came between.
    const queue = new LearningQueue(item.database);
    const [work] = item.database.read((sql) =>
      sql.all<{ kind: 'ticket'; subject_id: string; moment: string; note: string }>(
        "SELECT * FROM learning_work WHERE kind='ticket' AND subject_id=?",
        [whole_ticket],
      ),
    );
    const top = '---\ntype: concept\n---\n\nIcons.\n\n<!-- timeline -->\n\n';
    const remark = (note: string, words: string) =>
      `- **2026-03-02** | [[${note}]] (version 1) — "${words}" [Source: User]\n\n`;
    const other = remark(waiting_note, 'Keep green icons.');
    const gone = remark(work!.note, 'Review whole-gone.');
    const with_secret = remark('sources/notes/2026-03-02-pots', 'Use this. **Password:** Meadow89');
    item.pages.set('concepts/icons', top + clean_text(with_secret));
    queue.page_before(work!.note, {
      slug: 'concepts/icons',
      content: top + with_secret + other + gone,
    });
    const { words, points } = queue.pending(work!.note);
    queue.file(work!, START + 215, work!.note, words, points!);
    new LearningQueue(item.database).leave_out(
      whole_ticket,
      [{ since: 0, until: Number.MAX_SAFE_INTEGER }],
      START + 220,
    );
    await item.work_after(350);
    await item.learning.drain();
    expect(seen_urls).toEqual([]);
    expect(item.state(whole_ticket)).toMatchObject({ state: 'done' });
    expect(item.pages.get('concepts/icons')).toContain(other.trim());
    expect(item.pages.get('concepts/icons')).not.toContain('whole-gone');
    expect(item.pages.get('concepts/icons')!.match(/Use this\./g)).toHaveLength(1);
    expect([...item.pages.keys()].join()).not.toContain(whole_ticket.replaceAll('_', '-'));
  }
}

async function sends_long_link_parts_and_resumes_failed() {
  const filing_prompts: string[] = [];
  const long_body =
    'PART_ONE_MARKER ' +
    'Ad copy example alpha. '.repeat(2900) +
    'PART_TWO_MARKER ' +
    'Ad copy example beta. '.repeat(2900) +
    'PART_THREE_MARKER';
  let throw_part_two_once = true;
  let wait_part_three_once = true;
  const { database, learning, pages, work_after } = learning_with(
    async (asked) => {
      if (asked.text.includes('You pull out the things')) {
        return {
          things: [
            point('Read https://long.example.test/full-book'),
            point('Read https://short.example.test/second'),
          ],
        };
      }
      if (!asked.use) return 'DONE';
      filing_prompts.push(asked.text);
      const thing_ids = [...asked.text.matchAll(/^### Thing (\d+)/gm)].map((m) => Number(m[1]));
      if (asked.text.includes('"part":2,"total":3') && throw_part_two_once) {
        throw_part_two_once = false;
        return 'not valid json';
      }
      if (asked.text.includes('"part":3,"total":3') && wait_part_three_once) {
        wait_part_three_once = false;
        return {
          things: thing_ids.map((thing) => ({
            thing,
            did: 'waiting',
            pages: [],
            reason: 'transient error on part 3',
          })),
        };
      }
      if (asked.text.includes('https://long.example.test/full-book')) {
        const marker = asked.text.includes('PART_ONE_MARKER')
          ? 'PART_ONE_MARKER'
          : asked.text.includes('PART_TWO_MARKER')
            ? 'PART_TWO_MARKER'
            : 'PART_THREE_MARKER';
        const existing = pages.get('concepts/long-guide') ?? '---\ntype: concept\n---\n';
        await asked.use('put_page', {
          slug: 'concepts/long-guide',
          content: `${existing}\n${marker}`,
        });
        return {
          things: thing_ids.map((thing) => ({
            thing,
            did: 'write',
            pages: ['concepts/long-guide'],
          })),
        };
      }
      return {
        things: thing_ids.map((thing) => ({ thing, did: 'skip', pages: [], reason: 'checked' })),
      };
    },
    () => 'person',
    {
      fetch_link: async (url) => ({
        status: 'fetched',
        url,
        final_url: url,
        kind: 'article',
        title: url.includes('full-book') ? 'Long Guide' : 'Short Guide',
        author: null,
        published: null,
        site: null,
        notice: null,
        text: url.includes('full-book') ? long_body : 'Short second article text.',
      }),
    },
  );

  add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'user', text: 'Read https://long.example.test/full-book' },
        { by: 'user', text: 'Read https://short.example.test/second' },
      ],
    }),
  );
  // Attempt 1: part 1 succeeds and is persisted immediately; part 2 throws non-JSON.
  await work_after();
  await learning.drain();
  // Attempt 2: resumes directly at part 2 (never re-files part 1); part 2 succeeds, part 3 returns waiting.
  await work_after(120 * 1000);
  await learning.drain();
  // Attempt 3: resumes directly at part 3 (never re-files part 1 or part 2) and completes.
  await work_after(700 * 1000);
  await learning.drain();

  const part1_calls = filing_prompts.filter((p) => p.includes('"part":1,"total":3'));
  const part2_calls = filing_prompts.filter((p) => p.includes('"part":2,"total":3'));
  const part3_calls = filing_prompts.filter((p) => p.includes('"part":3,"total":3'));
  expect(part1_calls).toHaveLength(1);
  expect(part2_calls).toHaveLength(2);
  expect(part3_calls).toHaveLength(2);
  expect(part2_calls[1]).toContain('"continuation":true');
  expect(part3_calls[1]).toContain('"continuation":true');

  // Exactly one page created, with every part written once and zero repeated text.
  const guide_pages = [...pages.keys()].filter((k) => k.startsWith('concepts/'));
  expect(guide_pages).toEqual(['concepts/long-guide']);
  const body = pages.get('concepts/long-guide')!;
  expect(body.match(/PART_ONE_MARKER/g)).toHaveLength(1);
  expect(body.match(/PART_TWO_MARKER/g)).toHaveLength(1);
  expect(body.match(/PART_THREE_MARKER/g)).toHaveLength(1);
  for (const prompt of filing_prompts) {
    expect(prompt.length).toBeLessThan(100_000);
  }

  // Part 2 waits with its fetched text. Then the User asks to leave the link out.
  const url = 'https://manual.example.test/spare-key';
  const [first_part, second_part] = ['ALPHA_FIRST_PART', 'OMEGA_SECOND_PART'];
  let asks_to_leave_out = false;
  let second_part_fails = true;
  let new_reading_fails = false;
  const after_request: string[] = [];
  const item = learning_with(
    async (asked) => {
      if (new_reading_fails && queue.left_out(id).length) return 'I could not.';
      if (asked.text.includes('You pull out the things'))
        return {
          things: ['Keep our notes short.', `Read ${url}.`]
            .filter((words) => asked.text.includes(words))
            .map(point),
          unsaved: asks_to_leave_out
            ? [{ scope: 'part', request: 'Do not save the link.', secret: 'The link.' }]
            : [],
        };
      const sentences = [...asked.text.matchAll(/^(\d+)\. \(message \d+\) (.*)$/gm)];
      if (sentences.length)
        return {
          named: sentences
            .filter(([, , words]) => /https|the link/.test(words!))
            .map(([, number]) => ({ number: Number(number), why: 'The link.' })),
        };
      if (!asked.use) return 'DONE';
      if (asks_to_leave_out) after_request.push(asked.text);
      if (asked.text.includes(second_part) && second_part_fails) return 'not valid json';
      const things = [];
      for (const [, thing] of asked.text.matchAll(/^### Thing (\d+)/gm)) {
        const slug = asked.text.includes(url) ? 'concepts/manual' : 'how-we-work/short-notes';
        await asked.use('put_page', { slug, content: '---\ntype: concept\n---\nFiled.\n' });
        things.push({ thing: Number(thing), did: 'write', pages: [slug] });
      }
      return { things };
    },
    () => 'person',
    {
      fetch_link: async () => ({
        status: 'fetched',
        url,
        final_url: url,
        kind: 'article',
        title: 'Manual',
        author: null,
        published: null,
        site: null,
        notice: null,
        text: `${first_part} ${'one word. '.repeat(6_500)}${second_part} ${'two words. '.repeat(3_000)}`,
      }),
    },
  );
  const id = add_invented_ticket(
    item.database,
    ticket({ talk: [{ by: 'user', text: `Keep our notes short. Read ${url}.` }] }),
  );
  await item.work_after();
  await item.learning.drain();
  const queue = new LearningQueue(item.database);
  const { note } = item.database.read((sql) =>
    sql.get<{ note: string }>('SELECT note FROM learning_work WHERE subject_id=?', [id]),
  )!;
  const waiting = queue.pending(note).points!;
  expect(waiting[0]).toContain(second_part);
  expect(waiting[0]).not.toContain(first_part);
  asks_to_leave_out = true;
  second_part_fails = false;
  item.pages.delete('how-we-work/short-notes');
  const later = item.options().now + 30;
  add_later_words(item.database, id, 'Do not save the link.', later - 1);
  item.database.write((tx) => tx.run('UPDATE tickets SET done_at=? WHERE id=?', [later, id]));
  // The new reading fails until the work is set aside, and then the User presses "Try again".
  new_reading_fails = true;
  for (const wait of [30, 60, 600, 3600, 4 * 3600, 60]) await item.work_after(wait);
  const with_note = () =>
    item.database.read((sql) =>
      sql.get('SELECT state FROM learning_work WHERE note=? ORDER BY rowid', [note]),
    );
  expect(with_note()).toEqual({ state: 'set_aside' });
  expect(after_request).toEqual([]);
  new_reading_fails = false;
  item.learning.try_again();
  for (const wait of [30, 60, 600]) {
    await item.work_after(wait);
    await item.learning.drain();
  }
  expect(with_note()).toEqual({ state: 'done' });
  expect(item.state(id)).toEqual({ state: 'done', attempts: 0 });
  expect(after_request.join('\n')).toContain('Keep our notes short.');
  expect(after_request.join('\n')).not.toMatch(/spare-key|_PART/);
  expect(item.pages.has('how-we-work/short-notes')).toBe(true);
  const saved = JSON.stringify([
    queue.pending(note),
    item.pages.get(note),
    ...item.originals.values(),
  ]);
  expect(saved).toContain('Keep our notes short.');
  expect(saved).not.toMatch(/spare-key|_PART/);
}
