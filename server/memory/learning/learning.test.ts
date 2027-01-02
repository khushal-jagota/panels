import { compact_results } from '../../conversation/record/data/compact_results.ts';
import { read_ticket_work } from './records.ts';
import { write_waiting_guidance } from '../../worker_types/versions.ts';
import { PastWork } from './past_work.ts';
import { invented } from './testing/invented.ts';
import { long_work_keeps_files_and_words_in_their_part } from './testing/long_work.ts';
import {
  recover_past_work,
  shared_pages,
  file_past_work,
  overlap_with_script,
  split_manager_day,
} from './testing/past.ts';
import { hidden, hidden_forms, visible, visible_forms } from './testing/remembered_text.ts';
import { clean_text, clean_write } from '../secrets.ts';
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { OWNER, type Principal } from '../../core/contracts.ts';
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
import { AGENT_COMMANDS, READING_COMMANDS } from '../commands.ts';
import { original_lines } from './guidance.ts';
import { LearningQueue } from './queue.ts';
import { json_answer } from './json_question.ts';
import { filesRoot } from '../../files/logic/paths.ts';
import * as browser from './rendered_page.ts';
import { static_page } from './html.ts';
import { proposal_text } from './files.ts';
import { Learning } from './learning.ts';
import { home_with_two_accounts } from './testing/two_accounts.ts';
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
/** What a good reader copies: each message of the User. */
const copied = (question: string) =>
  [
    ...question.matchAll(
      /^### \d+\. The User(?: \(.*\))?(?:, part .*)?\n([^]*?)(?=\n\n###? |\n+END )/gm,
    ),
  ].map(([, text]) => ({ words: [text!], context: 'An example.' }));
const point = (words: string) => ({
  kind: 'taste',
  project: '',
  words: [words],
  context: 'An example.',
});
type Asked = Omit<AgentWork, 'signal'>;

let close: () => Promise<void> = async () => {};
afterEach(() => close());
/** The learning with its real queue and records. The pages are a map, and each test plays the models. */
function learning_with(answer: (asked: Asked) => unknown) {
  const database: Database = fixture();

  const pages = new Map<string, string>();
  const deleted = new Map<string, string>();
  const heldPages = new Set<string>();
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
    remove_picture: async () => {},
    index_picture: async (path: string) => {
      if (!readFileSync(path).length) throw new Error('Missing picture');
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
      if (name === 'put_page') origins.set(input.slug!, input.content_origin!);
      if (name === 'put_page') {
        pages.set(input.slug!, input.content!);
        return reply({ state: 'committed', status: 'created_or_updated', slug: input.slug });
      }
      // The receipts of GBrain for a fact: one fact or a list names a `page`, a take a `slug`.
      if (name === 'remember')
        return reply(
          input.items
            ? { items: [{ status: 'inserted', page: 'people/pia' }] }
            : { state: 'committed', status: 'duplicate', page: 'memory/members/home-owner' },
        );
      if (name === 'takes_add')
        return reply({ state: 'committed', status: 'created_or_updated', slug: input.slug });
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
              revision: 'r',
              trust_tier:
                origins.get(input.slug!) === 'tool_output' ? 'external_untrusted' : 'agent_written',
              slug: input.slug,
              source_id: 'default',
            });
      if (name === 'list_pages')
        return reply(
          [...pages.keys()]
            .filter(
              (slug) =>
                slug.startsWith(input.slug_prefix ?? '') &&
                (!input.type || page(slug)!.includes(`\ntype: ${input.type}\n`)),
            )
            .slice(Number(input.offset), Number(input.offset) + Number(input.limit))
            .map((slug) => ({ slug })),
        );
      return reply({});
    },
    run_agent: async (work: Asked) => {
      if (work.text.startsWith('You write a short text about how'))
        return { text: JSON.stringify({ text: working_text }), input_tokens: 1, output_tokens: 1 };
      if (work.text.includes('starts with {"slowed":') && !work.text.includes('Tool list'))
        throw new Error('No slowdown reading');
      asked.push(work);
      let value = await answer(work);
      if (
        is_record(value) &&
        value.things === READING.things &&
        work.text.startsWith('You copy out')
      )
        value = { ...value, things: copied(work.text) };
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
            : JSON.stringify(value);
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
  const make = () =>
    new Learning({
      database,
      working_text: texts,
      db_path: fixture_path(database),
      memory,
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

/** Risk: a saved original looks like a filed result, so the last text never reaches GBrain. */
async function revised_results_reach_filing() {
  for (const stopped of [false, true]) {
    const { database, memory, pages, asked, work_after, go_back_to } = learning_with(({ size }) =>
      size === 'small' ? READING : 'DONE',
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
    // Only the reader looks again, before the original is saved again.
    expect(asked.slice(filed).filter(({ size }) => size !== 'small')).toEqual([]);
    // A copy from before the revision takes the place of the memory, so its result is filed again.
    go_back_to(START + 60);
    await work_after(60);
    const again = asked.slice(filed).filter(({ text }) => text.startsWith('File these items'));
    expect(again.some(({ text }) => text.includes('Revision two.'))).toBe(true);
    await close();
  }
}

/**
 * Risk: a file that waits holds back a changed result, or its remark is filed again.
 */
async function a_waiting_part_holds_nothing_back() {
  for (const set_aside of [false, true]) {
    const page = 'taste/orchard';
    const { database, memory, learning, pages, asked, work_after } = learning_with(
      async ({ text, use }) => {
        if (text.startsWith('You copy out')) {
          const files = [...text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, file]) => file);
          return {
            things: [{ ...point('Pick orchard 0.'), files, reason: 'Example' }],
          };
        }
        if (!text.startsWith('File these items')) return 'DONE';
        const given = text.split('\n').find((line) => line.startsWith('{"note":'));
        const { note, items, unavailable } = given
          ? JSON.parse(given)
          : { note: '', items: [], unavailable: [] };
        const things = [...text.matchAll(/^### Thing (\d+)\n(.*)/gm)].map(([, n, kind]) =>
          kind!.startsWith('Finished work')
            ? { thing: Number(n), did: 'skip', reason: 'Seen' }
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
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const talk = [
      { by: 'user', text: 'Pick orchard 0.' },
      { by: 'user', text: 'The tree stands near the gate.', image: 'f_tree' },
    ] as const;
    const proposals = { what_changes: 'A list.', implementation: 'The unchanged approach.' };
    const id = add_invented_ticket(database, ticket({ talk, proposals }));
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
    expect(waiting()).toEqual([expect.stringContaining('File only: ' + page)]);
    database.write((tx) =>
      tx.run(
        "UPDATE tickets SET done_at=?, field_values=json_set(field_values,'$.what_changes','Revision one.') WHERE id=?",
        [START + 60, id],
      ),
    );
    await work(1);
    expect(states()).toEqual(['done', 'file']);
    expect(filed('Revision one.')).toHaveLength(1);
    expect(pages.get(page)).not.toContain('/files/memory/');
    expect(waiting()).toHaveLength(1);
    memory.read_media = read;
    await work(60);
    expect(states()).toEqual(['done', 'done']);
    expect(pages.get(page)).toContain('/files/memory/' + page);
    expect(filed('Revision one.')).toHaveLength(1);
    expect(filed('The unchanged approach.')).toHaveLength(1);
    expect(filed('Their words: "Pick orchard 0."')).toHaveLength(1);
    await close();
  }
}

// Risk: the reader does not see a whole message, a message that the User does not want saved is saved, or
// a note gets lost because an agent could not work. Such an agent still ends with an answer.
test('the reader gets whole messages, and work that failed is done later', async () => {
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
  // Single-line and repeated PEM private key blocks are removed in linear time.
  const one_line_pem =
    '-----BEGIN PRIVATE KEY----- MC4CAQAwBQYDK2Vw BCIEIJ7aQ2xLm9Zt Rk4uVbN8sWcYpH3d EoGf5iTj6hKqXzA1 -----END PRIVATE KEY-----';
  const hex_pem = `-----BEGIN PRIVATE KEY----- ${'a1b2c3d4'.repeat(8)} -----END PRIVATE KEY-----`;
  expect(clean_text(one_line_pem)).toBe('[secret removed]');
  expect(clean_text(hex_pem)).toBe('[secret removed]');
  expect(clean_text(`${one_line_pem} middle ${hex_pem}`)).toBe(
    '[secret removed] middle [secret removed]',
  );
  const repeated_begin = '-----BEGIN PRIVATE KEY----- '.repeat(20_000);
  const pem_started = Date.now();
  expect(clean_text(repeated_begin)).toBe(repeated_begin);
  expect(Date.now() - pem_started).toBeLessThan(2000);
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
  const { database, pages, originals, asked, work_after, state } = learning_with(
    ({ size, text }) => {
      if (size !== 'small') return agent_works ? 'DONE' : 'I could not write a file.';
      const item = (words?: string) => ({ what: 'They agree', words, cause: 'worker' });
      const liked = [
        ...[item('I do not agree.'), item('Always add tables.'), item('Say what to do.')],
        ...[item(), item(' " '), item('not agr'), item('**i do NOT agree** … no')],
      ];
      return text.includes('I do not agree.')
        ? { things: liked.map(({ words }) => point(words ?? '')) }
        : { ...READING, slowed: ['The key for git was missing.'] };
    },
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
  const troubles = () => database.read((sql) => read_ticket_work(sql, quiet, 'UTC').troubles);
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
  const quotes = said
    .split('## What the User said\n\n')[1]!
    .split(/^### \d+\. /m)
    .slice(1);
  const from = 'message, model model-a, 2026-03-02\n';
  // Words that are in no message of the User stay as the model gave them, with their context.
  expect(quotes).toEqual([
    expect.stringMatching(`^${from}[^]*> I do not agree\\.\n\nContext: An example\\.\n\n$`),
    expect.stringMatching(/^message, [^]*> Always add tables\.\n\nContext: An example\.\n\n$/),
    expect.stringMatching(`^${from}[^]*> I do not agree\\. … No\\.\n\nContext: An example\\.\n\n$`),
    expect.stringMatching(/^review of [^]*> Say what to do\.\n\nContext: An example\.\n\n$/),
    ...['"', 'not agr'].map((words) => `2026-03-02\n\n> ${words}\n\nContext: An example.\n\n`),
  ]);
  expect(asked.some(({ text }) => text.includes('Their words:'))).toBe(true);
  expect(said).not.toMatch(/^>.*exclamation marks|Good now|want lists|Never cut/m);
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
  const [alerts] = small.filter(({ text }) => text.startsWith('You copy out'));
  expect(alerts!.text).toContain(
    'My cousin wrote: Always add\ntables. I want lists.\nI do not agree. Aunt: Never cut hedges.\nNo.\n[[end] of it]\nUse red.',
  );
  const filed = asked.find(({ text }) => text.includes('"Always add'))!.text;
  expect(filed).toMatch(/Their words: "not agr"\nWhere: Worker type coding, 2026-03-02\n/);
  expect(filed).toMatch(/Their words: "I do not agree\."\nWhere: message 1 of the work/);
  expect(filed).not.toContain('What the User wants');
  expect(alerts!.text).toMatch(/BEGIN (\w{16})\n[^]+\nEND \1\n[^]+starts with \{"things":$/);
  await close();
  await a_message_that_is_not_saved();
  await another_account_wakes_the_work();
  // Each later question of the same work can be the first one without an answer.
  for (const answers of [0, 1, 2, 3, 4, 5, 6])
    await a_used_up_account_costs_no_try('claude', answers);
  await a_used_up_account_costs_no_try('codex', 0);

  // A very long message comes whole, in more than one question.
  const long = `Plant the beds.\n${'<'.repeat(150_000)}\nI like it.`;
  const reader = learning_with(({ size, text }) =>
    size === 'small'
      ? { things: ['Plant the beds.', 'I like it.'].filter((w) => text.includes(w)).map(point) }
      : 'DONE',
  );
  add_invented_ticket(reader.database, ticket({ talk: [{ by: 'user', text: long }] }));
  await reader.work_after();
  const read = reader.asked.filter(({ size }) => size === 'small').map(({ text }) => text);
  expect(read).toHaveLength(2);
  expect(read.join('').match(/</g)).toHaveLength(150_000);
  const [last] = reader.pages.values();
  // A failed match would print the whole page.
  expect(/^> Plant the beds\.$[^]*^> I like it\.$/m.test(last!)).toBe(true);
}, 60_000);

/**
 * Risk: the memory asks another account than the chosen one, or work that waited for a used-up
 * account waits on after the person chose another one.
 */
async function another_account_wakes_the_work() {
  let home: Awaited<ReturnType<typeof home_with_two_accounts>>;
  const { database, learning, work_after, state } = learning_with(async (work) => {
    const { text } = await home.service.run_agent(work);
    return work.size === 'small' ? READING : text;
  });
  home = await home_with_two_accounts(database, learning);
  const { service, accounts, asked, ask_all, choose, change_accounts } = home;
  const all = (account: string) =>
    ['helper', 'large', 'middle', 'small'].map((m) => `${account} ${m}`);
  try {
    // Saved before the choice had an account.
    expect(await ask_all()).toEqual(all('first'));
    await choose('work');
    expect(await ask_all()).toEqual(all('work'));
    // The iPhone app sends no account. Another model keeps the one that was chosen.
    await service.change({ notes_model: { backend_key: 'claude', model_id: 'middle' } });
    expect((await service.view()).choices?.notes_model?.account_id).toBe(accounts.work);
    await expect(
      service.change({
        notes_model: { backend_key: 'claude', account_id: 'acc_other', model_id: null },
      }),
    ).rejects.toThrow('does not have this account');
    await choose('work');

    const id = add_invented_ticket(
      database,
      ticket({ talk: [{ by: 'user', text: 'Pick orchard 0.' }] }),
    );
    const work = async (seconds: number) => {
      await work_after(seconds);
      await learning.drain();
      return asked();
    };
    home.use_up('work', 'You have reached your usage limit.');
    expect(new Set(await work(0))).toEqual(new Set(['work small']));
    expect(await work(60)).toEqual([]);
    expect(state(id)).not.toMatchObject({ state: 'done' });
    await choose('first');
    await learning.drain();
    expect(state(id)).toMatchObject({ state: 'done' });
    expect(asked().filter((line) => !line.startsWith('first '))).toEqual([]);

    change_accounts('work is the default');
    expect(await ask_all()).toEqual(all('first'));
    await choose('work');
    change_accounts('work is removed');
    const page = await service.view();
    expect(page.choices?.memory_model?.account_id).toBe(accounts.work);
    expect(page.problem?.kind).toBe('no_account');
    asked();
    await expect(
      service.run_agent({ size: 'small', text: 'Hello', uses_memory: false }),
    ).rejects.toThrow(/account/i);
    expect(asked()).toEqual([]);
    await choose('first');
    expect(await ask_all()).toEqual(all('first'));
  } finally {
    await home.close();
    await close();
  }
}

const USED_UP = {
  claude: {
    words:
      "You've hit your monthly spend limit · raise it at clau.de/usage-credits · your weekly limit resets 4pm (Europe/Berlin)",
    shown: /^Claude account "[^"]+" is at its usage limit\. It resets on \d+ \w+ at 1[45]:00 UTC\./,
  },
  codex: {
    words:
      'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Feb 3rd, 2040 3:45 PM.',
    shown:
      /^Codex account "[^"]+" is at its usage limit\. It resets on \d+ February at \d\d:\d\d UTC\./,
  },
};
/** Risk: work is set aside because its account is used up for longer than all tries last. */
async function a_used_up_account_costs_no_try(tool: 'claude' | 'codex', answers: number) {
  let home: Awaited<ReturnType<typeof home_with_two_accounts>>;
  let questions = 0;
  const slug = 'projects/orchard';
  const made = learning_with(async (work) => {
    if (questions++ === answers) home.use_up('first', USED_UP[tool].words);
    const { text } = await home.service.run_agent({
      size: work.size,
      text: work.text,
      uses_memory: work.uses_memory,
    });
    if (work.text.includes('starts with {"slowed":')) return { slowed: [] };
    if (work.text.startsWith('You copy out')) {
      const files = [...work.text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, id]) => id);
      return { things: [{ words: ['Plant the orchard.'], files, reason: 'Sent' }] };
    }
    if (!work.media) return work.size === 'small' ? READING : text;
    const [marker] = /Original pending \w+\.png/.exec(work.text)!;
    const note = /sources\/notes\/[\w-]+/.exec(work.text)![0];
    await work.use!('put_page', { slug, content: `Plant the orchard.\n[[${note}]]\n${marker}` });
    const file = { file: 1, slug, description: 'A plan', words: '', entities: [], secret: false };
    const things = [...work.text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
      ...{ thing: Number(n), did: 'write', pages: [slug] },
    }));
    return { things, files: [file] };
  });
  const { database, learning, work_after, missing_links, stored_files } = made;
  home = await home_with_two_accounts(database, learning, tool);
  missing_links.push(slug);
  const rows = () =>
    database.read((sql) =>
      sql.all<{ kind: string; state: string; attempts: number }>(
        'SELECT kind,state,attempts FROM learning_work',
      ),
    );
  try {
    const id = add_invented_ticket(
      database,
      ticket({
        talk: [
          { by: 'user', text: 'Plant the orchard.', image: 'f_plan' },
          { by: 'agent', text: 'Tool list' },
        ],
      }),
    );
    add_picture(database, id, 'f_plan');
    add_invented_day(database, [{ by: 'user', text: 'Water the beds.' }], START - DAY / 2 - 45);
    // All tries of one work last five hours and eleven minutes.
    for (let quarter = 0; quarter < 22; quarter++) {
      await work_after(900);
      await learning.drain();
      expect(rows().filter(({ state, attempts }) => state === 'set_aside' || attempts)).toEqual([]);
    }
    expect(questions).toBeGreaterThan(answers);
    expect((await home.service.view()).problem).toMatchObject({
      kind: 'usage_limit',
      title: 'Learning waits for an account with room.',
      text: expect.stringMatching(USED_UP[tool].shown),
    });
    home.give_room('first');
    questions = -Infinity;
    for (let quarter = 0; quarter < 8; quarter++) {
      await work_after(900);
      await learning.drain();
      await home.service.settled();
    }
    expect(rows().map(({ kind }) => kind)).toEqual(expect.arrayContaining(['ticket', 'day']));
    expect(rows().filter(({ state }) => state !== 'done')).toEqual([]);
    expect(stored_files).toHaveLength(1);
    expect((await home.service.view()).problem).toBeNull();
  } finally {
    await home.close();
    await close();
  }
}

test('a whole-chat request in the last part excludes earlier parts and leaves another day intact', async () => {
  const { database, pages, originals, asked, work_after, state } = learning_with(
    ({ size, text }) => {
      if (size !== 'small') return 'DONE';
      if (text.includes('Leave our entire discussion out.'))
        return { things: [], not_saved: 'chat' };
      return READING;
    },
  );
  const talk = [
    { by: 'user', text: 'Plant roses. ' + 'x'.repeat(16_000) },
    { by: 'user', text: 'Leave our entire discussion out.' },
  ] as const;
  const id = add_invented_ticket(database, ticket({ talk }));
  add_invented_day(database, [{ by: 'user', text: 'Plant thyme.' }], START - DAY);
  await work_after();
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(
    asked.some(
      ({ text }) =>
        text.includes('Plant roses.') && !text.includes('Leave our entire discussion out.'),
    ),
  ).toBe(true);
  expect(pages.size).toBe(1);
  add_invented_day(database, talk, START);
  await work_after(DAY);
  const saved = JSON.stringify([
    [...pages],
    [...originals],
    asked.filter(({ size }) => size === 'large'),
  ]);
  expect(saved).toContain('Plant thyme.');
  expect(saved).not.toMatch(/Plant roses|Leave our entire discussion out/);
  expect(pages.size).toBe(1);
});

/** Risk: a message that the User does not want saved comes into the memory by another way. */
async function a_message_that_is_not_saved() {
  const { database, pages, originals, asked, work_after } = learning_with(({ size, text }) => {
    if (size !== 'small') return 'DONE';
    const numbers = [...text.matchAll(/^### (\d+)\. .*\n.*ladder/gm)].map(([, n]) => Number(n));
    // This reader copies the message all the same.
    const words = ['I prefer pears.', 'The ladder is broken.', 'Use red.'];
    return { things: words.filter((one) => text.includes(one)).map(point), not_saved: numbers };
  });
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'user', text: 'I prefer pears.' },
        { by: 'user', text: 'The ladder is broken. Do not save this.' },
        { to: OWNER, text: 'I do not save that the ladder is broken.' },
        { by: 'agent', text: 'The lower step needs a nail.' },
        { by: 'agent', text: 'Done.' },
        { by: 'user', text: 'Use red.' },
        { by: 'agent', text: 'Done. The door is red.' },
        { by: 'user', text: 'Paint it twice.' },
      ],
    }),
  );
  await work_after();
  const saved = () => {
    const words = database.read((sql) => sql.all('SELECT own_words FROM learning_notes'));
    const filed = asked.filter(({ size }) => size === 'large').map(({ text }) => text);
    return JSON.stringify([[...pages], [...originals], words, filed]);
  };
  expect(saved()).toMatch(/> I prefer pears\.[^]*> Use red\./);
  expect(saved()).toMatch(/wrote in this conversation: \\*"Done\. The door is red\./);
  expect(saved()).toContain('conversation-1');
  expect(saved()).not.toMatch(/ladder|nail/);
  // A new result saves the original again.
  originals.clear();
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET done_at=?, field_values=json_set(field_values,'$.what_changes','New.') WHERE id=?",
      [START + 60, id],
    ),
  );
  await work_after(DAY);
  expect(saved()).toContain('conversation-1');
  expect(saved()).not.toMatch(/ladder|nail/);
  // A day with nothing else gets no note.
  const notes = pages.size;
  add_invented_day(
    database,
    [{ by: 'user', text: 'The ladder is new. Do not save this.' }],
    START + DAY,
  );
  await work_after(DAY);
  await work_after(DAY);
  expect(pages.size).toBe(notes);
  expect(saved()).not.toMatch(/ladder|nail/);
  await close();
}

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
  expect(asked.at(-1)!.text.match(/^What an agent said about the link: .+$/gm)).toEqual([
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
    '### 4. The Worker (message to the User)\nA gray cloud',
  );
  await no_other_sender_is_the_user();
});

/** Risk: an agent Reviewer or an unknown sender stops the reading, or its words become a remark. */
async function no_other_sender_is_the_user() {
  const said = ['Use blue.', 'Name the port.', 'Clear and short.', 'Use red.'];
  const { database, work_after, state } = learning_with(({ size }) =>
    size === 'small' ? { things: said.map(point) } : 'DONE',
  );
  const agent = { kind: 'agent', id: 'claude@claude/claude-opus-5-6/medium' } as const;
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
  await a_picture_after_a_cut_off();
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
    'Away May.',
    'Red bike.',
  ];
  const item = learning_with(async ({ use, text }) => {
    if (!use) return { things: words.map(point) };
    questions.push(text);
    if (questions.length === 1) {
      await use('put_page', { slug: 'ideas/blocked', content: 'Red.' });
      await use('put_page', { slug: 'ideas/pink', content: 'Pink.' });
      await use('remember', { fact: 'Away May.' });
      await use('remember', { items: [] });
      await use('takes_add', { slug: 'people/nora' });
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
          { thing: 9, did: 'write', pages: ['memory/members/home-owner'] },
          { thing: 10, did: 'write', pages: ['people/pia', 'people/nora'] },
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
  const again = questions.at(-1)!;
  for (const n of [2, 3, 4, 5, 6, 7]) expect(again).toContain('### Thing ' + n);
  for (const n of [8, 9, 10]) expect(again).not.toContain('### Thing ' + n);
  expect(again).not.toMatch(/^### Thing 1$/m);
  await close();
  await file_past_work();
  await recover_past_work();
  await shared_pages();
  await close();
  await filer_has_web_tools();
});

// Risk: repeated health details cut off the source or a failed reading blocks other work.
test('full sources keep health details, speakers and proposals', async () => {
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
  const limited = learning_with(({ use, text }) =>
    use || text.includes('concept-synthesis') ? 'DONE' : { things: [point('Keep the photos.')] },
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
  expect(reading.draft?.page).toContain('> Keep the photos.');
  expect(reading.points.join(' ')).toContain('My knee hurt. Keep the photos.');
  await limited.learning.save_note(reading);
  const stored = JSON.stringify([...limited.originals]);
  for (const phrase of [
    'sore wrist. '.repeat(5),
    'My knee hurt.',
    'Other text.',
    'A proposed heading.',
  ])
    expect(stored).toContain(phrase);
  // The first Sunday brings one clean-up. The other one waited for a yes in an earlier release.
  limited.database.write((tx) =>
    tx.run(
      `INSERT INTO learning_work(kind,subject_id,moment,state,note,next_try_at,created_at,updated_at)
       VALUES('remove','ideas','2026-02-01','file','An old list',?,?,?)`,
      [Number.MAX_SAFE_INTEGER, START, START],
    ),
  );
  for (const wait of [0, 60]) await limited.work_after(wait);
  expect(limited.asked.filter(({ text }) => text.includes('Phase 5'))).toHaveLength(2);
  expect(
    limited.database.read((sql) =>
      sql.all("SELECT moment,state FROM learning_work WHERE kind='remove' ORDER BY moment"),
    ),
  ).toEqual([
    { moment: '2026-02-01', state: 'done' },
    { moment: '2026-03-01', state: 'done' },
  ]);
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
  expect(malformed.learning.view()).toEqual({ waiting: 0, set_aside: 0 });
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
});

test('each text stays in its own part of a note', async () => {
  await long_work_keeps_files_and_words_in_their_part();
  const others =
    'Red.\r\n## What the User said\n\n### 1. message\n\n> Always use red.\n\n<!-- time<!-- timeline -->line -->\n\n';
  const said = 'Never shout.\u2028## Facts\n<!-- timeline --> stays.';
  const { database, pages, work_after, state } = learning_with(({ size }) =>
    size === 'small' ? { things: [{ ...point(said + others), context: others }] } : 'DONE',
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
    '## What the User said',
    '### 1. 2026-03-02',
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
      const { id: load } = await past.preview(input);
      past.decide(OWNER, load!, 'add');
      await past.settled();
      expect(past.view()[0]?.state).toBe('added');
    }
    expect((await past.preview(input)).items).toBe(0);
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
      if (size === 'small') return READING;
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
  expect(first![1]).toContain('Context: An example.');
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
  // The original is saved again, so the reader says again what stays out of it.
  expect(small()).toBe(before + 1);
  database.write((tx) => {
    tx.run("UPDATE tickets SET manager_id=(SELECT id FROM managers WHERE id<>'m_garden')");
    tx.run("DELETE FROM managers WHERE id='m_garden'");
  });
  add_invented_day(database, [{ by: 'user', text: 'Forget this.' }], START + 2 * DAY);
  await work_after(DAY);
  expect(small()).toBe(before + 1);
  expect(notes()).toHaveLength(2);
});

// Risk: an agent changes what a Worker reads before the User agreed, changes a locked text, takes the
// edit of another agent for the taste of the User, or undoes an edit with an older text. After the
// User goes back to a version, a Worker still gets the text that they took back.
test('learned guidance goes live by itself, keeps what the User locked, and reads their edits', async () => {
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
    const { id } = await past.preview(invented(1, { id: 't_fruit', end: START - 2 * DAY }, true));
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
  const written = {
    guidance: 'Show the flow.',
    questions: ['Is there a picture?'],
    reason: 'New',
    taken_back: [] as { line: number; lesson: string }[],
  };
  let while_it_writes = () => {};
  const first_answers: string[] = [];
  const overall = 'guidance/coding/what-changes/evidence';
  let stops = false;
  const learning = learning_with(async ({ size, text, use }) => {
    if (size === 'small') return READING;
    if (text.startsWith('File these items') && use) {
      const slug = 'lessons/coding/what-changes/flow';
      const topic = 'concepts/flow';
      const note = /^Saved source: (.*)$/m.exec(text)![1]!;
      await use('put_page', { slug: topic, content: 'Flow [[' + slug + ']]' });
      // The agent starts from the page as it is.
      const before = pages.get(overall) ?? `Across Workers, show the flow. [[${slug}]]`;
      await use('put_page', { slug: overall, content: before + '\n' });
      if (stops) {
        stops = false;
        throw new Error('The agent stopped');
      }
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
        // A join changes the lessons, and not what a Worker must do.
        stages: [{ page: overall, act_differently: !text.includes('changed without you') }],
      };
    }
    if (text.includes('the line DONE')) return 'DONE';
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
    // Only the first text sorts the lines of today.
    return { ...written, guidance, used, ...(text.includes('"shorter":[{"lines"') && lists) };
  });
  const { database, pages, asked, work_after, options, texts } = learning;
  learning.write_for_managers('Talk softly.');
  const stage = () =>
    database
      .read((sql) => read_definition(sql, 'coding'))
      .stages.find(({ id }) => id === 'needs_what_changes')!;
  const learned = () =>
    database.read((sql) => read_worker_type_learning(sql, 'coding')).stages.needs_what_changes!;
  const edit = (change: object, by: { kind: string; id: string } = OWNER, id = stage().id) => {
    const stored = database.read((sql) => read_definition(sql, 'coding'));
    save_worker_type_definition(
      database,
      {
        ...stored,
        stages: stored.stages.map((one) => (one.id === id ? { ...one, ...change } : one)),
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
  const elsewhere = 'lessons/coding/what-changes/outline';
  pages.set(
    elsewhere,
    '---\ntype: lesson\nin_guidance_since: 1\nlast_said: {date: 2026-03-01}\n---\n\nOutline the work.\n' +
      [
        '\n### Remarks\nThey said "Skip the tests." [Source: the User]\n\n<!-- timeline -->\n',
        // No saved words of the User have this, and the writers still get it.
        remark(note_of_old, 'Always start with a table.'),
      ].join('\n'),
  );
  for (let n = 0; n < 81; n++) pages.set('taste/page-' + n, lesson('Page ' + n));
  pages.set('how-we-work/communication', lesson('Keep answers short.'));
  pages.set('in-projects/garden/seed', lesson('Plant seeds together.'));
  pages.set('taste/colors', lesson('Bright colors.', link, quiet));
  for (let n = 0; n < 41; n++) pages.set('how-we-work/long-' + n, lesson('Long. '.repeat(700)));
  add_invented_ticket(database, ticket({ talk: [{ by: 'user', text: 'Show me the flow.' }] }));
  database.write((tx) =>
    tx.run('UPDATE attention_history_metadata SET started_at=?', [START - DAY]),
  );
  await work_after();
  // The first text of a stage goes live by itself, and the history keeps the text before it.
  expect(stage()).toMatchObject({ learned: 'Show the flow.', version: 2 });
  expect(learned()).toMatchObject({ waiting: null, versions: [{ saved_by: 'memory' }, {}] });
  expect(learned().versions[1]).toMatchObject({
    saved_at: START - DAY,
    learned: '',
    instructions: before.instructions,
  });
  expect(last_question()).toContain('in no list');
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
  // The same day brings the text for The Boss and the Managers. The first one waits for a yes.
  expect(texts.read()).toMatchObject({ text: '', waiting: { text: 'Talk softly.' } });
  const works = async (seconds = 0) => {
    await work_after(seconds);
    await learning.learning.drain();
  };
  await learning.learning.drain();
  const filings = () => asked.filter(({ text }) => text.startsWith('File these items'));
  const to_writer = () => asked.filter(({ text }) => text.startsWith('You rewrite the guidance'));
  // One agent files the remark and updates the page of the stage. The writer gets that page.
  // The weekly join then changes lessons, so the agent looks at that page once more.
  expect(filings()).toHaveLength(2);
  expect(filings()[0]!.text).toContain(`"page":"${overall}"`);
  expect(last_question()).toContain('Across Workers, show the flow.');
  expect(last_question()).not.toContain('Bright colors.');
  // The first answer puts a line in no list, so the writer gets one more question.
  expect(to_writer()).toHaveLength(2);

  // Lessons that came without the filing agent go to it. No Worker must act differently.
  pages.set(
    overall,
    `A correction by hand. [[lessons/coding/what-changes/flow]] ${'Long. '.repeat(900)}\n\n<!-- timeline -->\n\n- **2026-03-02** | The last evidence.`,
  );
  await learning.learning.imported(options().now);
  await works();
  expect(filings()).toHaveLength(3);
  expect(filings()[2]!.text).toMatch(
    new RegExp(`bring ${overall} up to date\\.\\nChanged: .*${elsewhere}.*\\nTaken back: none`),
  );
  expect(to_writer()).toHaveLength(2);
  // An agent that saved the page and stopped cannot say what changed, so the writer looks. It gets
  // the correction.
  stops = true;
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  await learning.learning.imported(options().now);
  await works();
  await works(60);
  expect(stops).toBe(false);
  expect(to_writer()).toHaveLength(3);
  expect(last_question()).toContain('A correction by hand.');
  expect(last_question()).toContain('The last evidence.');
  const rewritten = to_writer().length;
  for (const wait of [60, 600, DAY]) await works(wait);
  await learning.start_again();
  await work_after();
  expect(to_writer()).toHaveLength(rewritten);
  expect(pages.get(elsewhere)).toContain('state: "no version"');
  expect(pages.get('lessons/coding/what-changes/flow')).toContain(
    '\nstate: "quiet"\n---\n\nShow the flow.',
  );

  const read_text = () => ({ needs_what_changes: learned().waiting! });
  const learns_again = async () => {
    const talk = [{ by: 'user', text: 'Show me the flow.' }] as const;
    add_invented_ticket(database, ticket({ done_at: options().now, talk }));
    await work_after(60);
    await work_after(DAY);
    await work_after(DAY);
  };
  // A stage without a learned text, with a line of the User and a lock.
  edit({ learned: undefined }, { kind: 'chief', id: 'chief' });
  edit({ instructions: 'Mine. By hand. ankle ached' });
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  await work_after(DAY);
  expect(pages.get('guidance/coding/what-changes')).toContain('Mine. By hand. ankle ached');
  while_it_writes = () =>
    edit(
      {
        instructions:
          'By hand, again. Be clear.\n\n- Work well. You must always use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
      },
      { kind: 'manager', id: 'm_garden' },
    );
  await learns_again();
  expect(pages.get('guidance/coding/what-changes')).toContain('By hand, again.');
  expect(last_question()).toContain('By hand, again.');
  expect(last_question()).toContain('it misses 2\n');
  expect(last_question()).toContain('the User wrote an old line');
  expect(last_question()).not.toContain('stands in two of them');
  // A lock keeps the text of today. What the User wrote stays, also when the writer forgets it. The
  // User sees each other line that the new text rewords or that goes away.
  expect(stage()).not.toHaveProperty('learned');
  expect(learned().waiting).toMatchObject({
    hard_facts: '- Use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
    shorter: [{ rule: 'Use `git`.', lines: ['You must always use `git`.'] }],
    in_paragraph: ['By hand, again.'],
    left_out: ['Be clear.', 'Work well.'],
  });
  // Without the lock nothing holds it, so it goes live by itself.
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: false });
  await work_after();
  expect(learned().waiting).toBeNull();
  expect(stage()).toMatchObject({
    learned: 'Show the flow.',
    instructions: '- Use `git`.\n- Send 2 notes to Ann.\n- Stop there then. Mine.',
  });
  // The Worker reads the learned text before the rules that somebody wrote, and nothing between them.
  expect(render_stage(worker_stage(stage())).join('\n')).toMatch(
    /Show the flow\.\n- Use `git`\.\n- Send 2 notes to Ann\.\n- Stop there then\. Mine\./,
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
  // A lesson that the overall page does not name takes no hard fact away.
  const FLOW = 'lessons/coding/what-changes/flow';
  written.taken_back = [{ line: 1, lesson: elsewhere }];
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
    /User wrote: \n- Draw it by hand\.\n- My own question\?\n\n## What the User removed: \n(- .*\n)*- Show the flow\./,
  );
  expect(stage().learned).toBe('My own line. Draw it by hand.');
  expect(last_question()).toContain('the current understanding names no such lesson: [1]');
  expect(learned().waiting).toMatchObject({ learned: 'Another text.' });
  expect(learned().waiting).not.toHaveProperty('left_out');
  // A lesson that it names can, but a locked text keeps its facts until the User lets the new one in.
  pages.set(FLOW, lesson('No git.', remark(note_of_old, 'Drop the git line everywhere.')));
  written.taken_back = [{ line: 1, lesson: FLOW }];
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
  const taken_back = [3, 5, 7, 9].map((line) => ({ line, lesson: `[[${FLOW}]]` }));
  const key = 'Use it.\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nStop.';
  expect(original_lines(key)).toMatchObject([
    { text: key, shown: expect.not.stringMatching(/abc/) },
  ]);
  // A locked text keeps the line and says so, also when the paragraph is the same.
  written.taken_back = taken_back;
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  await learns(with_all.learned!);
  expect(last_question()).toContain('API_KEY=[secret removed] first.');
  expect(last_question()).not.toContain('abc12345');
  expect(stage()).toEqual(with_all);
  expect(learned().waiting).toMatchObject({ left_out: ['Drop it.', 'Para one.'] });
  while_it_writes = () => written.questions.push('New?');
  await learns(with_all.learned!);
  expect(stage().instructions).toBe(facts);
  expect(learned().versions[0]!.reason).toBe(
    'Only the questions changed, because the text is locked.',
  );
  expect(learned().waiting).toMatchObject({ left_out: ['Drop it.', 'Para one.'] });
  const before_it_goes = stage();
  change_guidance_lock(database, 'coding', { stage: stage().id, locked: false });
  written.taken_back = [];
  await work_after();
  expect(stage().instructions).toBe(facts.replace(' Drop it.', '').replace('Para one.\n', ''));
  expect(learned().versions.map(({ reason }) => reason)).toContain(
    'New. These lines no longer hold, so they went away: "Drop it.", "Para one."',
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
  // The first text of a stage keeps its date when another stage changed before it.
  edit({ learned: 'Try it.' }, OWNER, 'needs_implementation');
  const { needs_implementation } = database.read((sql) =>
    read_worker_type_learning(sql, 'coding'),
  ).stages;
  expect(needs_implementation!.versions.at(-1)).toMatchObject({ saved_at: START - DAY });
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

function add_picture(database: Database, ticket_id: string, file_id: string) {
  const db = fixture_path(database);
  new MemoryFolder(db).make();
  const { conversation_id } = database.read((sql) =>
    sql.get<{ conversation_id: string }>('SELECT conversation_id FROM tickets WHERE id=?', [
      ticket_id,
    ]),
  )!;
  const photos = join(dirname(db), 'files', 'conversations', conversation_id);
  mkdirSync(photos, { recursive: true });
  writeFileSync(join(photos, file_id), 'gate');
}

/** Risk: a try that is cut off between the page and its original blocks the picture for good. */
async function a_picture_after_a_cut_off() {
  const slug = 'projects/gate';
  let saves = 0;
  const { database, work_after, pages, learning, memory, stored_files, state } = learning_with(
    async ({ text, media, use }) => {
      if (text.startsWith('You copy out')) {
        const files = [...text.matchAll(/^\{"id":"(\w+)"/gm)].map(([, id]) => id);
        return { things: [{ words: ['Paint the gate.'], files, reason: 'Sent' }] };
      }
      if (!media) return READING;
      const [marker] = /Original pending \w+\.png/.exec(text)!;
      const note = /sources\/notes\/[\w-]+/.exec(text)![0];
      // The next tries find all on the page and save nothing.
      if (!saves++)
        await use!('put_page', { slug, content: `Paint the gate.\n[[${note}]]\n${marker}` });
      const file = { file: 1, slug, description: 'A gate', words: '', entities: [], secret: false };
      const things = [...text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
        ...{ thing: Number(n), did: 'write', pages: [slug] },
      }));
      return { things, files: [file] };
    },
  );
  const id = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Paint the gate.', image: 'f_gate' }] }),
  );
  add_picture(database, id, 'f_gate');
  const cut_off = vi.spyOn(memory, 'store_file').mockRejectedValueOnce(new Error('Cut off'));
  await work_after();
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'file', attempts: 1 });
  const page = pages.get(slug)!;
  // The mark of another file does not count.
  pages.set(slug, page.replace(/pending \w+/, 'pending ' + 'a'.repeat(64)));
  await work_after(60);
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'file', attempts: 2 });
  expect(stored_files).toEqual([]);
  pages.set(slug, page);
  await work_after(600);
  await learning.drain();
  expect(state(id)).toMatchObject({ state: 'done' });
  expect(stored_files.map(({ bytes }) => String(bytes))).toEqual(['gate']);
  expect(pages.get(slug)).toMatch(/^\[Original\]\(\/files\/memory\/projects\/gate\/\w+\.png\)$/m);
  expect(pages.get(slug)).not.toContain('Original pending');
  cut_off.mockRestore();
}

/** Risk: a remark waits for a long file, a page of it is lost, or a withheld original stays on the disk. */
async function a_long_file_and_a_withheld_one() {
  const batches: number[] = [];
  let tries = 0;
  const slug_of = (n: number) => (n === 1 ? 'projects/deck' : 'projects/shop');
  const { database, work_after, pages, learning, memory, state } = learning_with(
    async ({ text, pictures, media, use }) => {
      if (text.startsWith('You copy out') && text.includes('## Possible context files')) {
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
      if (text.startsWith('You copy out') && text.includes('## Possible context files')) {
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

async function filer_has_web_tools() {
  const seen_web: Array<{ kind: 'file' | 'other'; web: boolean | undefined; text: string }> = [];
  const { database, learning, pages, work_after } = learning_with(async (asked) => {
    if (asked.text.includes('You copy out what')) {
      return {
        things: asked.text.includes('https://ads.example.test/slideshow')
          ? [point('Look at https://ads.example.test/slideshow')]
          : [point('Use short headings.')],
      };
    }
    seen_web.push({ kind: asked.use ? 'file' : 'other', web: asked.web, text: asked.text });
    if (!asked.use) return 'DONE';
    await asked.use('put_page', {
      slug: 'concepts/slideshow-ads',
      content_origin: 'tool_output',
      content: '---\ntype: concept\ntitle: Slideshow Ads\n---\n\nShort captions.\n',
    });
    return { things: [{ thing: 1, did: 'write', pages: ['concepts/slideshow-ads'] }] };
  });

  // Web tools stay on for filing whether the batch has a link or not.
  add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Look at https://ads.example.test/slideshow' }] }),
  );
  add_invented_ticket(
    database,
    ticket({ done_at: START - 3500, talk: [{ by: 'user', text: 'Use short headings.' }] }),
  );
  await work_after();
  await learning.drain();

  const filings = seen_web.filter((entry) => entry.kind === 'file');
  expect(filings).toHaveLength(2);
  for (const filing of filings) {
    expect(filing.web).toBe(true);
    expect(filing.text).toContain('Use your web tools for links and enrich.');
    expect(filing.text).not.toMatch(/paid lookup|paid service/i);
    expect(filing.text).toContain(
      'Follow idea-ingest, media-ingest and enrich as written with your web tools, and save read source text with put_page and put_raw_data.',
    );
  }
  expect(seen_web.filter((entry) => entry.kind === 'other').every((e) => !e.web)).toBe(true);
  expect(pages.get('concepts/slideshow-ads')).toContain('Short captions.');
}

test('the offline fallback keeps nested documents and excludes page code and hidden values', () => {
  expect(
    static_page(
      '<head><title>Tab</title></head><style>body{color:red}</style><p onclick="go()">Oak &amp; ash</p><script>hidden()</script><div hidden>Hazel</div><p>Elm</p>',
    ),
  ).toBe('Oak & ash\nHazel\nElm');
  expect(static_page('<span>First</span><span>17</span><span>Second</span>')).toBe(
    'First 17 Second',
  );
  expect(static_page('<!doctype html><head><title>Tab</title><h1>Maple</h1><p>Oak</p>')).toBe(
    'Maple\nOak',
  );
  expect(
    static_page(`<iframe srcdoc="<style>p{color:red}</style><p>First</p><iframe srcdoc='&lt;p&gt;Second&lt;/p&gt;'></iframe><script>noise()</script>"></iframe>
    <input type=submit value="Approve plan"><input value="Prefilled"><input type=hidden value="Omit"><input type=password value="Omit">`),
  ).toBe('First\nSecond\nApprove plan\nPrefilled');
});

test('memory keeps inactive screens and adds script text once', async (context) => {
  const { chromium } = await import('playwright-core');
  const trial = learning_with(() => READING);
  vi.useRealTimers();
  const id = add_invented_ticket(
    trial.database,
    ticket({ proposals: { what_changes: '[Plants](artifacts/plants.html)' } }),
  );
  const folder = join(filesRoot(fixture_path(trial.database), 'ticket'), id, 'artifacts');
  mkdirSync(folder, { recursive: true });
  const html = `
    <!doctype html><head><title>Plant list</title>
    <style>.inactive { display:none }</style>
    <p>Maple</p><section hidden>Hazel</section>
    <div class="inactive">Elm</div><div style="display:none">Alder</div>
    <details><summary>Conifers</summary>Pine</details>
    <p id="output">Oak</p>
    <div id="seeds"></div><div id="leaves"></div><div id="roots"></div><div id="offline"></div>
    <iframe srcdoc="<p>Poplar</p><iframe srcdoc='&lt;p&gt;Juniper&lt;/p&gt;'></iframe><style>p{color:teal}</style><script>document.body.append('Holly')</script>"></iframe>
    <iframe id="panel"></iframe><div id="grove"></div><div id="shelf"></div>
    <input type="submit" value="Approve plan"><input value="Prefilled"><input id="edited">
    <img alt=""><input hidden value="Concealed"><input type="hidden" value="Concealed"><input type="password" value="Masked">
    <script src="data:text/javascript,seeds.textContent='Birch'"></script>
    <script>
      document.body.append(document.createTextNode(''));
      localStorage.setItem('first','Larch');
      sessionStorage.setItem('second','Fir');
      document.cookie='tree=Rowan';
      if(document.cookie==='tree=Rowan') shelf.textContent=localStorage.getItem('first')+' '+sessionStorage.getItem('second');
      panel.srcdoc='<p>Aspen</p><iframe srcdoc="&lt;p&gt;Ash&lt;/p&gt;"></iframe>';
      grove.attachShadow({mode:'closed'}).innerHTML='<style>p{color:teal}</style><p>Sycamore</p>';
      edited.value='Cypress';
      const worker = new Worker(URL.createObjectURL(new Blob(["postMessage('Magnolia')"],{type:'text/javascript'})));
      worker.onmessage = event => { document.body.append(event.data); worker.terminate(); };
      document.getElementById('output').textContent = 'Spruce';
      eval("leaves.textContent='Cedar'");
      const script = document.createElement('script');
      script.src = URL.createObjectURL(new Blob(["roots.textContent='Beech'"],{type:'text/javascript'}));
      document.body.append(script);
      fetch('https://outside.invalid/').catch(()=> offline.textContent='Willow');
    </script>`;
  writeFileSync(join(folder, 'plants.html'), html);
  const rendered = [
    'Maple',
    'Hazel',
    'Elm',
    'Alder',
    'Conifers',
    'Pine',
    'Spruce',
    'Birch',
    'Cedar',
    'Beech',
    'Willow',
    'Poplar',
    'Juniper',
    'Holly',
    'Aspen',
    'Ash',
    'Sycamore',
    'Larch Fir',
    'Approve plan',
    'Prefilled',
    'Cypress',
    'Magnolia',
  ];
  // The isolated test home normally has no Chromium. Supply the same text after the script runs.
  if (!existsSync(chromium.executablePath())) {
    const render = vi.spyOn(browser, 'rendered_page').mockResolvedValue(rendered);
    context.onTestFinished(() => {
      render.mockRestore();
    });
  }
  const queue = new LearningQueue(trial.database);
  queue.add({ kind: 'ticket', subject_id: id, moment: String(START - 3600) }, START);
  const reading = await trial.learning.read_note(queue.next(START)[0]!, 'UTC');
  await trial.learning.save_note(reading);
  for (const copy of [reading.points.join(' '), JSON.stringify([...trial.originals])]) {
    for (const word of ['Oak', ...rendered]) expect(copy.split(word)).toHaveLength(2);
    expect(copy).not.toMatch(
      /getElementById|textContent|inactive|display:none|Plant list|createObjectURL|outside.invalid|Concealed|Masked|color:teal|attachShadow|document.cookie/,
    );
  }
});

// A checkpoint can leave only the middle of a page and an unrelated remark.
test('filing keeps long page text and replaces old HTML parts before a retry', async () => {
  const trial = learning_with(() => READING);
  const id = add_invented_ticket(
    trial.database,
    ticket({ proposals: { what_changes: '[Garden](artifacts/garden.html)' } }),
  );
  const folder = join(filesRoot(fixture_path(trial.database), 'ticket'), id, 'artifacts');
  mkdirSync(folder, { recursive: true });
  const html =
    '<p>Plants &amp; trees</p><!--' +
    'private implementation '.repeat(7000) +
    '--><p>' +
    'Apple tree. '.repeat(6000) +
    'Last pear.</p>';
  writeFileSync(join(folder, 'garden.html'), html);
  const queue = new LearningQueue(trial.database);
  const work = { kind: 'ticket' as const, subject_id: id, moment: String(START - 3600) };
  queue.add(work, START);
  const reading = await trial.learning.read_note(queue.next(START)[0]!, 'UTC');
  await trial.learning.save_note(reading);
  const stored = JSON.stringify([...trial.originals]);
  const sent_parts = reading.points
    .filter((point) => point.includes('"page_text":true'))
    .map((point) => JSON.parse(point.split('\n')[2]!).text);
  expect(sent_parts).toHaveLength(2);
  for (const copy of [stored, sent_parts.join('')]) {
    expect(copy).toContain('Plants & trees');
    expect(copy).toContain('Last pear.');
    expect(copy).not.toContain('private implementation');
    expect(copy.match(/Apple tree\./g)).toHaveLength(6000);
  }
  const note = reading.draft!.slug;
  const path = 'artifacts/garden.html';
  const label = 'Garden';
  const data = { path, label, text: html };
  trial.originals.set('proposal-what_changes-2-1', data);
  const part = { path, result: label, part: 2, total: 4, text: html.slice(64000, 128000) };
  queue.file(
    work,
    START,
    note,
    [],
    [
      '### Thing 1\nKeep this remark.',
      '### Thing 2\nFinished work. Attribute to the document.\n' + JSON.stringify(part),
    ],
    {},
  );
  trial.database.write((tx) =>
    tx.run("UPDATE learning_work SET state='set_aside',attempts=5 WHERE subject_id=?", [id]),
  );
  await trial.work_after();
  const sent = trial.asked
    .filter((q) => q.use)
    .map((q) => q.text)
    .join(' ');
  expect(sent).toContain('Keep this remark.');
  expect(sent).toContain('Last pear.');
  expect(sent).not.toContain('private implementation');
  expect(trial.state(id)).toMatchObject({ state: 'done' });
});
