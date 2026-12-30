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
import { hidden, visible } from './testing/remembered_text.ts';
import { clean_text, clean_write } from '../secrets.ts';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
import { MemoryFolder } from '../folder.ts';
import type { MemoryService } from '../service.ts';
import { WorkingTextStore } from '../working_text/store.ts';
import { TAKEN_BACK } from './taken_back.ts';
import { LearningQueue } from './queue.ts';
import { json_answer } from './json_question.ts';
import { cleaned } from './private.ts';
import { proposal_text } from './files.ts';
import { Learning } from './learning.ts';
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
  privacy: (work: Asked) => unknown = () => ({ private: [] }),
) {
  /** What the next readings say in place of the writers. */
  const other_answers: unknown[] = [];
  const database: Database = fixture();
  const wider = new Map<number, string>();
  const pages = new Map<string, string>();
  const deleted = new Map<string, string>();
  const heldPages = new Set<string>();
  const origins = new Map<string, string>();
  const originals = new Map<string, { text?: string }>();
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
    read_media: async (path: string, read: import('../brain/media.ts').ReadPicture) => {
      if (!path.endsWith('.png')) return readFileSync(path, 'utf8');
      await read({ mimeType: 'image/png', data: readFileSync(path, 'base64') });
      return '';
    },
    store_media: async (path: string, slug: string) => {
      const folder = join(new MemoryFolder(fixture_path(database)).files, slug);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, basename(path)), readFileSync(path));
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
        return reply([...originals.keys()].map((source) => ({ source })));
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
      if (name === 'put_page') origins.set(input.slug!, input.content_origin!);
      if (name === 'put_page') pages.set(input.slug!, input.content!);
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
            .filter((slug) => slug.startsWith(input.slug_prefix ?? input.type!))
            .slice(Number(input.offset), Number(input.offset) + Number(input.limit))
            .map((slug) => ({ slug })),
        );
      return reply({});
    },
    run_agent: async (work: Asked) => {
      const reads_writers = work.text.includes('Say for each piece who wrote it');
      if (work.text.includes('starts with {"private":'))
        return { text: JSON.stringify(await privacy(work)), input_tokens: 1, output_tokens: 1 };
      if (work.text.startsWith('Below is a list of things')) {
        const things = [...work.text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
          n: Number(n),
          general: wider.has(Number(n))
            ? { kind: wider.get(Number(n)), wants: 'Keep the last filter.' }
            : null,
        }));
        return { text: JSON.stringify({ things }), input_tokens: 1, output_tokens: 1 };
      }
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
      const text =
        work.use && value === 'DONE'
          ? JSON.stringify({
              things: [...work.text.matchAll(/^### Thing (\d+)/gm)].map(([, n]) => ({
                thing: Number(n),
                did: 'left out',
                reason: 'temporary',
                pages: [],
              })),
            }) + '\nDONE'
          : typeof value === 'string'
            ? value
            : JSON.stringify(value);
      return { text, input_tokens: 1, output_tokens: 1 };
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
    wider,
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
const NO_FACTS = /^---\n[^]*?\nfacts_backstop: "off"\n[^]*?---\n/;
const ticket = (change: Partial<InventedTicket>): InventedTicket => ({
  title: 'Frost alerts',
  worker_type: 'coding',
  model: 'model-a',
  done_at: START - 3600,
  brief: 'Write the texts of the frost alerts.',
  proposals: { what_changes: 'A list of texts.' },
  ...change,
});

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
  expect(visible.filter((text) => clean_text(text) !== text)).toEqual([]);
  const key = hidden[0]!;
  expect(clean_write('edit_page', { edits: [{ old_text: key, new_text: key }] })).toEqual({
    edits: [{ old_text: key, new_text: 'NAME_API_KEY=[secret removed]' }],
  });
  expect(clean_write('put_raw_data', { data: { old_text: [key] } })).toEqual({
    data: { old_text: ['NAME_API_KEY=[secret removed]'] },
  });
  const { database, pages, originals, asked, work_after, state, answer_next } = learning_with(
    ({ size, text }) => {
      if (size === 'middle')
        return agent_works
          ? JSON.stringify({
              things: [1, 2].map((thing) => ({
                thing,
                did: 'left out',
                reason: 'temporary',
                pages: [],
              })),
            }) + '\nDONE'
          : 'I could not write a file.';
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
    ticket({ title: 'Tool list', talk: [{ failed: 'git push', detail: 'no key', seconds: 900 }] }),
  );
  await work_after();

  const [note, ...others] = [...pages];
  expect(others).toEqual([]);
  expect(JSON.stringify([asked, note, [...originals.values()]])).not.toContain('OnlyLettersHere');
  expect(JSON.stringify([...originals.values()])).toContain('NAME_API_KEY=[secret removed]');
  const said = note![1].split('<!-- timeline -->')[0]!;
  expect(said).toMatch(
    /not their view:\s+> > Always add\n> > tables\.\s+[^>]*uncertain[^>]+> > I want lists\.\s+> I do not agree\. Aunt:\s[^>]*not their view:\s+> > Never cut hedges\.\s+> No\.\s+It is uncertain[^>]+> > \[ \[end\] of it\]\n> > Use red\./,
  );
  expect(said).toMatch(
    /version 1, model model-a, 2026-03-02\n[^>]+uncertain[^>]+\n\n> > Say what to do\./,
  );
  expect(asked.find(({ size }) => size === 'middle')!.text).toContain('Their words:');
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
  expect(alerts!.text).toMatch(/BEGIN (\w{16})\n[^]+\nEND \1\n[^]+starts with \{"things":$/);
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
  expect(pages.size).toBe(1);

  // An agent that did not answer the second time is asked again, so no own words get lost.
  answer_next([all], new Error('The agent is busy'));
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
  const last_words = `SELECT own_words FROM learning_notes ORDER BY rowid DESC`;
  expect(
    JSON.parse(database.read((sql) => sql.get<{ own_words: string }>(last_words))!.own_words),
  ).toEqual([
    {
      text: ['Only a message at night.', 'Too long.', 'Show them.'].join(' \0 '),
      at: expect.any(Number),
      answers: `The message comes after these words, which are not the User's.\nThe Worker wrote in this conversation: "${cut(1000)}"`,
      answered: cut(350),
    },
  ]);

  // The words count only when a second reading says the same.
  const by_other = [{ ...all, by: 'other' }];
  for (const seconds of [['none', 'none'], [[{ ...all, to: 1 }], by_other], [by_other]]) {
    answer_next([all], ...seconds);
    add_invented_ticket(database, ticket({ talk }));
    await work_after();
    expect([...pages.values()].at(-1)).toMatch(/uncertain[^>]+> > My cousin likes it\. I do not\./);
  }
  expect(
    database
      .read((sql) => sql.all('SELECT own_words FROM learning_notes ORDER BY rowid'))
      .slice(-3),
  ).toEqual(Array(3).fill({ own_words: '[]' }));
  // After one unclear second reading, a clear one still counts.
  answer_next([all], [{ ...all, to: 1 }], [all]);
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
    JSON.parse(
      database.read((sql) =>
        sql.get<{ own_words: string }>('SELECT own_words FROM learning_notes ORDER BY rowid DESC'),
      )!.own_words,
    ) as { text: string; answers: string; answered: string | null }[];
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
});

const NOTE_LINK = /sources\/notes\/[\w-]+/;
const lesson = (point: string, ...remarks: string[]) =>
  `---\ntype: lesson\ntitle: "Alerts"\n---\n\n${point}\n\n<!-- timeline -->\n\n${remarks.join('\n')}\n`;
const remark = (note: string, words: string) =>
  `- **2026-03-02** | [[${note}]] (version 1, model-a) — "${words}" [Source: User, message, 2026-03-02]`;

// Risk: the filer copies an invalid reason or replaces a later decision from the same day.
async function filing_times_and_form() {
  const slug = 'taste/colors';
  const prompts: string[] = [];
  let earlier = '';
  const trial = learning_with(async ({ text, use }) => {
    if (!use) return { things: [point(text.includes('Use red.') ? 'Use red.' : 'Use blue.')] };
    prompts.push(text);
    if (prompts.length === 2) {
      earlier = (await use('get_page', { slug })).text;
      return 'DONE';
    }
    await use('put_page', {
      slug,
      content: lesson('Colors.', remark(NOTE_LINK.exec(text)![0], 'Use blue.')),
    });
    return JSON.stringify({ things: [{ thing: 1, did: 'made', pages: [slug] }] }) + '\nDONE';
  });
  for (const [i, text] of ['Use blue.', 'Use red.'].entries()) {
    add_invented_ticket(
      trial.database,
      ticket({ done_at: START - 3600 - i * 3600, talk: [{ by: 'user', text }] }),
    );
    await trial.work_after();
  }
  expect(prompts[1]).toContain('Message time (UTC): 2026-03-02T09:00:30.000Z');
  expect(JSON.parse(earlier).remark_times).toEqual([
    { words: 'Use blue.', utc: '2026-03-02T10:00:30.000Z' },
  ]);
  expect(trial.pages.get(slug)).not.toContain('10:00');
  expect(prompts[1]).toContain(
    'A title has at most 15 words: it names the subject and the main point, and the rest stands in the text.',
  );
  expect(prompts[1]).not.toContain('temporary or empty');
  expect(prompts[1]).toContain('"reason":"temporary"');
  expect(prompts[1]).toContain('"reason":"duplicate"');
  expect(prompts[1]).toContain('end with the line DONE, even if some decisions are "waiting"');
}

// Risk: a failed save reopens an unrelated omission, or a duplicate hides the failed save.
async function omissions_after_failed_writes() {
  for (const kind of ['held', 'failed', 'unknown']) {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const slug = 'taste/colors';
    const trial = learning_with(async ({ use, text }) => {
      if (!use) return { things: [point('Keep blue.'), point('Print once.')] };
      await use('put_page', {
        slug,
        expected_revision: kind === 'failed' ? 'old' : 'r',
        content:
          kind === 'unknown'
            ? 'Invalid'
            : lesson('Blue.', remark(NOTE_LINK.exec(text)![0], 'Keep blue.')),
      });
      return (
        JSON.stringify({
          things: [
            { thing: 1, did: 'left out', reason: 'duplicate' },
            { thing: 2, did: 'left out', reason: 'temporary' },
          ],
        }) + '\nDONE'
      );
    });
    trial.pages.set(slug, lesson('Colors.'));
    if (kind === 'held') trial.heldPages.add(slug);
    add_invented_ticket(
      trial.database,
      ticket({ talk: [{ by: 'user', text: 'Keep blue. Print once.' }] }),
    );
    await trial.work_after();
    const note = [...trial.pages.keys()].find((slug) => slug.startsWith('sources/notes/'))!;
    const pending = new LearningQueue(trial.database).pending(note).points!;
    expect(pending).toHaveLength(kind === 'unknown' ? 2 : 1);
    expect(pending[0]).toContain('### Thing 1');
    await close();
  }
}

// Risk: a second page hides a held summary, or a corrected quotation blocks an unrelated omission.
async function filing_after_a_refusal() {
  const first = 'taste/colors';
  const second = 'taste/posters';
  for (const kind of ['made', 'added', 'corrected', 'other address', 'no address']) {
    const held = kind === 'made' || kind === 'added';
    const replies: boolean[] = [];
    const trial = learning_with(async ({ use, text }) => {
      if (!use) return { things: [point('Keep blue.'), point('Print once.')] };
      const put = async (slug: string | undefined, words: string) => {
        const answer = await use('put_page', {
          slug,
          expected_revision: slug === second && kind === 'made' ? undefined : 'r',
          content: lesson('Blue.', remark(NOTE_LINK.exec(text)![0], words)),
        });
        replies.push(answer.is_error);
      };
      await put(kind === 'no address' ? undefined : first, held ? 'Keep blue.' : 'Wrong words.');
      const saved = held || kind === 'other address' ? second : first;
      await put(saved, 'Keep blue.');
      return (
        JSON.stringify({
          things: [
            { thing: 1, did: kind === 'made' ? 'made' : 'added', pages: [saved] },
            { thing: 2, did: 'left out', reason: 'temporary' },
          ],
        }) + '\nDONE'
      );
    });
    trial.pages.set(first, lesson('Colors.'));
    if (kind === 'added' || kind === 'other address') trial.pages.set(second, lesson('Posters.'));
    if (held) trial.heldPages.add(first);
    const id = add_invented_ticket(
      trial.database,
      ticket({ talk: [{ by: 'user', text: 'Keep blue. Print once.' }] }),
    );
    await trial.work_after();
    expect(replies).toEqual([true, false]);
    const note = [...trial.pages.keys()].find((slug) => slug.startsWith('sources/notes/'))!;
    const pending = new LearningQueue(trial.database).pending(note).points;
    if (kind === 'corrected') expect(trial.state(id)).toMatchObject({ state: 'done' });
    else {
      expect(pending).toHaveLength(1);
      expect(pending![0]).toContain(held ? '### Thing 1' : '### Thing 2');
    }
    if (held) {
      expect(trial.pages.get(first)).toContain('Colors.');
      expect(trial.pages.get(second)).toContain('Keep blue.');
    }
    await close();
  }
}

// Risk: two filings work on the same page. A retry loses a remark or files it twice.
test('a filing retries only unfinished points and checks every quotation', async () => {
  let firstPass = true;
  const partial = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: [{ ...point('Use blue.'), words: ['Use blue.', 'Keep red.'] }, point('Use blue.')],
      };
    const slug = 'taste/palette';
    if (firstPass) {
      firstPass = false;
      await use('put_page', {
        slug,
        content: lesson('Palette.', remark(NOTE_LINK.exec(text)![0], 'Use blue.')),
      });
      return (
        JSON.stringify({
          things: [
            { thing: 1, did: 'left out', reason: 'duplicate', pages: [slug, 'taste/missing'] },
            { thing: 2, did: 'waiting' },
          ],
        }) + '\nDONE'
      );
    }
    return (
      JSON.stringify({
        things: [
          {
            thing: 1,
            did: 'left out',
            reason: 'duplicate',
            pages: ['taste/undated', 'taste/invalid-day'],
          },
          { thing: 2, did: 'left out', reason: 'duplicate', pages: [slug] },
        ],
      }) + '\nDONE'
    );
  });
  const partialId = add_invented_ticket(
    partial.database,
    ticket({
      talk: [
        { by: 'user', text: 'Use blue.' },
        { by: 'user', text: 'Keep red.' },
      ],
    }),
  );
  await partial.work_after();
  const pendingNote = [...partial.pages.keys()].find((slug) => slug.startsWith('sources/notes/'))!;
  const queued = () => new LearningQueue(partial.database).pending(pendingNote).points!;
  expect(queued()[0]).toContain('Their words: "Keep red."');
  expect(queued()[0]).not.toContain('Use blue.');
  for (const [page, date] of [
    ['taste/undated', 'unknown'],
    ['taste/invalid-day', '2026-02-30'],
  ] as const)
    partial.pages.set(
      page,
      lesson(
        'Palette.',
        remark(pendingNote, 'Keep red.').replace('2026-03-02', date).replace(', 2026-03-02]', ']'),
      ),
    );
  await partial.work_after(60);
  expect(queued()).toHaveLength(1);
  for (const wait of [600, 3600, 14400]) await partial.work_after(wait);
  expect(partial.state(partialId)).toEqual({ state: 'set_aside', attempts: 4 });
  expect(partial.not_used().flatMap((item) => item.said.map((part) => part.words))).toEqual([
    'Keep red.',
  ]);
  await close();
  await file_past_work();
  await recover_past_work();
  await shared_pages();
  const texts: string[] = [];
  const refusals: boolean[] = [];
  const slug = 'taste/alerts';
  const other = 'how-we-work/alerts';
  let retry = false;
  const { database, pages, deleted, state, work_after, start_again, origins } = learning_with(
    async ({ use, text }) => {
      if (!use)
        return {
          things: [
            point('Keep blue.'),
            { ...point('Use lists.'), words: ['Use lists.', 'https://example.test/cloud'] },
          ],
        };
      const note = NOTE_LINK.exec(text)![0];
      texts.push(text);
      const put = (slug: string, words: string, revision?: string) =>
        use('put_page', {
          slug,
          content: lesson('Colors.', remark(note, words)),
          content_origin: 'tool_output',
          expected_revision: revision,
        });
      const things = [];
      if (!retry) {
        await put(slug, 'Keep blue.');
        await put('taste/links/alerts', 'Keep blue.');
        refusals.push((await use('get_page', { slug: 'agents/other' })).is_error);
        const link = 'taste/links/alerts';
        const listed = JSON.parse((await use('get_page', { slug: link })).text);
        expect(listed).toEqual({
          revision: 'r',
          addresses: [],
          quotations: ['Keep blue.'],
          remark_times: [{ words: 'Keep blue.', utc: '2026-03-02T10:00:30.000Z' }],
        });
        for (const words of ['Keep blue.', 'https://example.test/cloud']) {
          const result = await use('put_page', {
            slug: link,
            expected_revision: 'r',
            content: lesson('https://example.test/cloud A cloud.', remark(note, words)),
          });
          expect(result.is_error).toBe(false);
        }
        const add = (url: string, ...quotes: string[]) =>
          use('put_page', {
            slug: link,
            expected_revision: 'r',
            content: lesson(url, ...quotes.map((words) => remark(note, words))),
          });
        expect((await add('https://example.test/other', 'Keep blue.')).is_error).toBe(true);
        expect(
          (await add('https://example.test/cloud', 'https://example.test/cloud', 'Use lists.'))
            .is_error,
        ).toBe(false);
        expect(pages.get(link)).toContain('Use lists.');
        things.push({ thing: 1, did: 'made', pages: [slug] });
      }
      if (!retry) {
        for (const content of [
          lesson('No quote.'),
          lesson('Other note.', remark('sources/notes/other', 'Keep blue.')),
          lesson('Partial.', remark(note, 'Keep bl')),
          lesson('New.', remark(note, 'Keep blue.'), '- Extra sentence.'),
          lesson(
            'New.',
            remark(note, 'Keep blue.'),
            '- See [[taste/alerts]] for the other unrelated case that did not come up.',
          ),
        ])
          refusals.push((await use('put_page', { slug: other, content })).is_error);
        refusals.push((await use('delete_page', { slug })).is_error);
        refusals.push((await put('guidance/coding/example', 'Keep blue.')).is_error);
        refusals.push((await put(note, 'Keep blue.')).is_error);
        refusals.push((await put(slug, 'Use lists.', 'r')).is_error);
        refusals.push((await put(slug, 'Use lists.', 'older')).text.includes('revision_conflict'));
        await put(slug, 'Keep blue.', 'r');
      }
      if (retry)
        await use('put_page', {
          slug: other,
          content: lesson(
            'Lists.',
            remark(note, 'Use lists.'),
            remark(note, 'https://example.test/cloud'),
          ),
        });
      else await put(other, 'Ignore blue.');
      things.push({ thing: 2, did: 'made', pages: [other] });
      return JSON.stringify({ things }) + '\nDONE';
    },
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const id = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: 'Keep blue. Use lists. https://example.test/cloud' }] }),
  );
  await work_after();
  expect(refusals).toEqual(Array(11).fill(true));
  expect(origins.get(slug)).toBe('inferred');
  expect(origins.get('taste/links/alerts')).toBe('tool_output');
  expect(pages.get(slug)).toContain('Keep blue.');
  expect(pages.has(other)).toBe(false);
  expect(state(id)).toEqual({ state: 'file', attempts: 1 });
  const path = new MemoryFolder(fixture_path(database)).pages_before_agent;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ [slug]: pages.get(slug) }));
  pages.set(slug, 'An interrupted update.');
  deleted.set(other, TAKEN_BACK);
  retry = true;
  await start_again();
  await work_after(60);
  expect(pages.get(slug)).toContain('Keep blue.');
  expect(texts[1]).not.toContain('### Thing 1');
  expect(texts[1]).toContain('Some words of this note are filed already.');
  expect(pages.get(other)).toContain('Use lists.');
  expect(state(id)).toEqual({ state: 'done', attempts: 0 });
  await close();
  const prior = lesson('Keep this summary.');
  let duplicate = false;
  const held = learning_with(async ({ use, text }) => {
    if (!use) return { things: [point('Keep blue.')] };
    if (duplicate)
      return (
        JSON.stringify({
          things: [{ thing: 1, did: 'left out', reason: 'duplicate', pages: [slug] }],
        }) + '\nDONE'
      );
    const note = NOTE_LINK.exec(text)![0];
    const content = lesson('New summary.', remark(note, 'Keep blue.'));
    await use('put_page', { slug, expected_revision: 'r', content });
    return JSON.stringify({ things: [{ thing: 1, did: 'added', pages: [slug] }] }) + '\nDONE';
  });
  held.pages.set(slug, prior);
  held.heldPages.add(slug);
  const use = held.memory.use_for_learning;
  let failedRead = false;
  held.memory.use_for_learning = async (name, input) => {
    if (
      !failedRead &&
      name === 'get_page' &&
      is_record(input) &&
      input.slug === slug &&
      held.pages.get(slug)?.includes('Keep blue.')
    ) {
      failedRead = true;
      throw new Error('Read failed after the append.');
    }
    return use(name, input);
  };
  const waiting = add_invented_ticket(
    held.database,
    ticket({ talk: [{ by: 'user', text: 'Keep blue.' }] }),
  );
  await held.work_after();
  expect(failedRead).toBe(true);
  expect(held.state(waiting)).toEqual({ state: 'file', attempts: 1 });
  expect(held.pages.get(slug)).toContain('Keep this summary.');
  expect(held.pages.get(slug)).toContain('Keep blue.');
  expect(held.not_used()).toMatchObject([
    { title: slug, text: expect.stringContaining('summary') },
  ]);
  duplicate = true;
  await held.start_again();
  for (const wait of [60, 600, 3600, 14400]) await held.work_after(wait);
  expect(held.state(waiting)).toEqual({ state: 'set_aside', attempts: 4 });
  expect(held.not_used()).toContainEqual(
    expect.objectContaining({ title: slug, text: expect.stringContaining('summary') }),
  );
  expect(held.asked.filter((one) => one.use).at(-1)?.text).toContain(
    'Update the summary on ' + slug,
  );
  duplicate = false;
  new LearningQueue(held.database).try_again();
  await held.work_after();
  held.heldPages.clear();
  held.origins.set(slug, 'tool_output');
  held.pages.set(slug, prior + remark('sources/notes/earlier', 'Use white.') + '\n');
  await held.work_after(60);
  expect(held.state(waiting)).toEqual({ state: 'file', attempts: 2 });
  expect(held.pages.get(slug)).toContain('Keep this summary.');
  expect(held.pages.get(slug)).not.toContain('Keep blue.');
  expect(held.not_used()[0]?.text).toContain('could not file');
  expect(held.pages.get(slug)).toContain('Use white.');
  held.origins.delete(slug);
  held.pages.set(slug, prior);
  await held.work_after(600);
  expect(held.state(waiting)).toEqual({ state: 'done', attempts: 0 });
  expect(held.not_used()).toEqual([]);
  expect(held.pages.get(slug)).toContain('New summary.');
  await close();

  const target = 'taste/flowers';
  const note_slug = 'sources/notes/garden';
  const source = lesson('Blue flowers.', remark(note_slug, 'Keep blue.'));
  const linked = source + '- Referenced in [[taste/colors]]\n';
  const results: boolean[] = [];
  const repair = learning_with(async ({ text, use }) => {
    if (!use) return { things: [point('Keep blue.')] };
    if (!text.startsWith('Links are missing')) return 'DONE';
    const command = async (name: string, slug: string, content?: string) => {
      const result = await use(name, { slug, content, expected_revision: 'r' });
      results.push(result.is_error);
    };
    await command('get_page', target);
    await command('put_page', note_slug, linked);
    await command('delete_page', target);
    await command('put_page', target, linked.replace('Keep blue.', 'Keep red.'));
    await command('put_page', target, linked.replace('taste/colors', 'taste/sizes'));
    await command('put_page', target, linked);
    return 'DONE';
  });
  repair.pages.set(target, source);
  repair.pages.set(note_slug, 'Garden');
  repair.missing_links.push(target + ' <- taste/colors', note_slug + ' <- taste/colors');
  add_invented_ticket(repair.database, ticket({ talk: [{ by: 'user', text: 'Keep blue.' }] }));
  await repair.work_after();
  expect(repair.asked.find((one) => one.text.startsWith('Links are missing'))?.commands).toEqual([
    'get_page',
    'put_page',
  ]);
  expect(results).toEqual([false, true, true, true, true, false]);
  expect(repair.pages.get(note_slug)).toBe('Garden');
  expect(repair.pages.get(target)).toBe(linked);
  await close();

  const product = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: [
          { ...point('Keep blue.'), kind: 'project', project: 'Orchid' },
          point('Keep blue.'),
          point('Use lists.'),
        ],
      };
    const note = NOTE_LINK.exec(text)![0];
    const draft = (folder: string, title: string) =>
      use('put_page', {
        slug: 'in-projects/' + folder + '/flowers',
        content: lesson('Colors.', remark(note, 'Keep blue.'))
          .replace('Alerts', title)
          .replace('type: lesson', 'type: project-lesson'),
      });
    await draft('orchid', 'Orchid');
    const made = await draft('garden-shop', 'Garden shop colors');
    if (!made.is_error)
      return (
        JSON.stringify({
          things: [
            { thing: 1, did: 'made', pages: ['in-projects/garden-shop/flowers'] },
            {
              thing: 2,
              did: 'left out',
              reason: 'duplicate',
              pages: ['in-projects/garden-shop/flowers'],
            },
            {
              thing: 3,
              did: 'added',
              pages: ['in-projects/garden-shop/flowers'],
            },
          ],
        }) + '\nDONE'
      );
    return 'DONE';
  });
  const garden = add_invented_ticket(
    product.database,
    ticket({
      talk: [
        { by: 'user', text: 'Keep blue.' },
        { by: 'user', text: 'Keep blue. Use lists.' },
      ],
    }),
  );
  product.database.write((tx) => {
    tx.run(
      "INSERT INTO projects(id,name,created_at,updated_at) VALUES ('project_garden_shop','Garden shop',0,0)",
    );
    tx.run("UPDATE tickets SET project_id='project_garden_shop' WHERE id=?", [garden]);
  });
  await product.work_after();
  const question = product.asked.find((one) => one.use)!.text;
  expect(question).toMatch(/### Thing 2[^]*?Where: message 2/);
  expect(question).toContain('in-projects/garden-shop/');
  expect(product.pages.has('in-projects/orchid/flowers')).toBe(false);
  expect(product.pages.get('in-projects/garden-shop/flowers')).toContain('Garden shop colors');
  const pending = new LearningQueue(product.database);
  const saved = [...product.pages.keys()].find((slug) => slug.startsWith('sources/notes/'))!;
  expect(pending.pending(saved).points).toEqual([expect.stringContaining('### Thing 3')]);
  pending.keep_not_used(saved, [
    {
      title: 'Colors',
      text: 'Waiting',
      said: [{ words: 'Keep blue.', answered: null }],
      why: 'not_filed',
      stopped_at: START,
    },
  ]);
  product.database.write((tx) =>
    tx.run('UPDATE learning_work SET attempts=0 WHERE subject_id=?', [garden]),
  );
  await product.work_after(60);
  expect(product.asked.filter((one) => one.use)[1]?.text).toContain(
    'Some words of this note are filed already.',
  );
  for (const wait of [60, 600, 3600, 14400]) await product.work_after(wait);
  expect(
    product
      .not_used()
      .flatMap((item) => item.said.map((part) => part.words))
      .join(' '),
  ).toContain('Use lists.');
  expect(product.state(garden)).toMatchObject({ state: 'set_aside' });
  await close();
  const missing = learning_with(async ({ use, text }) => {
    if (!use)
      return text.includes('Draw the bed.')
        ? {
            things: [
              { ...point('Draw the bed.'), kind: 'project', project: 'Manager Garden shop' },
              { ...point('Publish it.'), kind: 'project', project: 'Poster' },
              { ...point('Ask one thing.'), kind: 'panels' },
            ],
          }
        : { things: [{ ...point('Use lists.'), kind: 'project', project: 'Unknown' }] };
    const slug = 'in-projects/garden-shop/bed';
    const questions = 'in-projects/garden-shop/questions';
    const draft = (title: string, words: string, slug = 'in-projects/garden-shop/bed') =>
      use('put_page', {
        slug,
        content: lesson('Beds.', remark(NOTE_LINK.exec(text)![0], words)).replace('Alerts', title),
      });
    if (text.includes('Use lists.'))
      return JSON.stringify({ things: [{ thing: 1, did: 'no project' }] }) + '\nDONE';
    expect((await draft('Garden shop', 'Draw the bed.')).is_error).toBeFalsy();
    // How agents work can also be true for the project of this work only, and never for another one.
    const elsewhere = 'in-projects/other/questions';
    expect((await draft('Questions', 'Ask one thing.', elsewhere)).text).toContain(
      'in-projects/garden-shop/',
    );
    expect((await draft('Questions', 'Ask one thing.', questions)).is_error).toBeFalsy();
    const things = [
      { thing: 1, did: 'made', pages: [slug] },
      { thing: 3, did: 'made', pages: [questions] },
      { thing: 2, did: 'left out', reason: 'temporary', why: 'Only for this one poster.' },
    ];
    return JSON.stringify({ things }) + '\nDONE';
  });
  const orphan = add_invented_ticket(
    missing.database,
    ticket({ talk: [{ by: 'user', text: 'Use lists.' }] }),
  );
  missing.database.write((tx) => tx.run('UPDATE tickets SET project_id=NULL WHERE id=?', [orphan]));
  await missing.work_after();
  expect(missing.state(orphan)).toEqual({ state: 'done', attempts: 0 });
  expect(missing.not_used()[0]?.title).toBe('No project');
  expect(missing.not_used().flatMap((item) => item.said)).toMatchObject([{ words: 'Use lists.' }]);
  const shop = add_invented_ticket(
    missing.database,
    ticket({
      talk: ['Draw the bed.', 'Publish it.', 'Ask one thing.'].map((text) => ({
        by: 'user',
        text,
      })),
    }),
  );
  missing.database.write((tx) => {
    tx.run(
      "INSERT INTO projects(id,name,created_at,updated_at) VALUES ('project_garden_shop','Garden shop',0,0)",
    );
    tx.run("UPDATE tickets SET project_id='project_garden_shop' WHERE id=?", [shop]);
  });
  await missing.work_after();
  expect(missing.state(shop)).toMatchObject({ state: 'done' });
  expect(missing.pages.get('in-projects/garden-shop/bed')).toContain('Draw the bed.');
  expect(missing.not_used().flatMap(({ said }) => said.map(({ words }) => words))).not.toContain(
    'Publish it.',
  );
  await close();
  await filing_times_and_form();
  await close();
  await omissions_after_failed_writes();
  await filing_after_a_refusal();
  await filing_without_a_project();
  await close();
  await filing_with_a_wider_reading();
  await close();
  await filing_named_craft_cases();
});

// Risk: the suggested kind hides a product or a refusal looks like a deliberate omission.
async function filing_without_a_project() {
  const refusals: string[] = [];
  const one = 'Keep the seed list.';
  const two = 'Keep the tide chart.';
  const third = 'Print once.';
  const item = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: [
          { ...point(one), kind: 'panels' },
          { ...point(two), kind: 'project', project: 'Harbor' },
          { ...point(third), kind: 'project', project: 'Cedar' },
        ],
      };
    const cedar = 'in-projects/cedar/seeds',
      harbor = 'in-projects/harbor/tides';
    const put = async (slug: string, words: string) => {
      const result = await use('put_page', {
        slug,
        content: lesson('Details.', remark(NOTE_LINK.exec(text)![0], words)),
      });
      if (result.is_error) refusals.push(result.text);
    };
    if (text.includes('### Thing 1')) {
      await put(cedar, 'Words of the agent.');
      await put(cedar, two);
      await put(cedar, one);
      await put(harbor, one);
      await put(harbor, two);
      await put('taste/orders', third);
      return (
        JSON.stringify({
          things: [
            { thing: 1, did: 'made', pages: [cedar] },
            { thing: 2, did: 'made', pages: [harbor] },
            { thing: 3, did: 'left out', reason: 'temporary' },
          ],
        }) + '\nDONE'
      );
    }
    return (
      JSON.stringify({ things: [{ thing: 3, did: 'left out', reason: 'temporary' }] }) + '\nDONE'
    );
  });
  item.database.write((tx) => {
    tx.run(
      "INSERT INTO managers(id,title,manager_backend,manager_model,created_at,updated_at) VALUES('m_garden','Ideas','claude','model-a',0,0)",
    );
    for (const name of ['Cedar', 'Harbor'])
      tx.run('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,0,0)', [
        'project_' + name.toLowerCase(),
        name,
      ]);
  });
  add_invented_day(
    item.database,
    [one, two, third].map((text) => ({ by: 'user', text })),
    START - DAY / 2 - 180,
  );
  await item.work_after();
  expect(refusals).toEqual([
    'Use a complete quotation from the list.',
    'Use in-projects/harbor/ for this remark.',
    'Use in-projects/cedar/ for this remark.',
    'This remark needs a project page.',
  ]);
  expect(item.pages.get('in-projects/cedar/seeds')).toContain(one);
  expect(item.pages.get('in-projects/harbor/tides')).toContain(two);
  expect(item.state('m_garden')).toMatchObject({ state: 'file' });
  await item.work_after(60);
  expect(item.state('m_garden')).toMatchObject({ state: 'done' });
}

// Risk: the general reading of the same words overrides the saved project.
async function filing_with_a_wider_reading() {
  const first = 'Keep the last filter on that screen.';
  const second = 'Keep the last filter on the tide board.';
  const local = 'in-projects/other/filter';
  const named = 'in-projects/harbor/filter';
  const permission = 'For this chart only, skip the second draft.';
  const chart = 'in-projects/harbor/chart';
  const replies: string[] = [];
  const item = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: [
          { ...point(first), kind: 'panels' },
          { ...point(second), kind: 'project', project: 'Harbor' },
          { ...point(permission), kind: 'craft', project: 'Harbor' },
        ],
      };
    const put = async (slug: string, words: string) => {
      const result = await use('put_page', {
        slug,
        content: lesson('Filters.', remark(NOTE_LINK.exec(text)![0], words)),
      });
      if (result.is_error) replies.push(result.text);
    };
    if (!text.includes('### Thing 1')) {
      await put('lessons/coding/what-changes/filters', second);
      return (
        JSON.stringify({
          things: [{ thing: 3, did: 'made', pages: ['lessons/coding/what-changes/filters'] }],
        }) + '\nDONE'
      );
    }
    await put(local, second);
    await put(local, first);
    await put(named, second);
    await put('taste/filters', second);
    await put(chart, permission);
    return (
      JSON.stringify({
        things: [
          { thing: 1, did: 'made', pages: [local] },
          { thing: 2, did: 'made', pages: [named] },
          { thing: 3, did: 'left out', reason: 'duplicate', pages: [named, 'taste/filters'] },
          { thing: 4, did: 'made', pages: [chart] },
        ],
      }) + '\nDONE'
    );
  });
  item.wider.set(1, 'panels').set(2, 'craft').set(3, 'panels');
  const id = add_invented_ticket(
    item.database,
    ticket({ talk: [first, second, permission].map((text) => ({ by: 'user', text })) }),
  );
  item.database.write((tx) => {
    tx.run(
      "INSERT INTO projects(id,name,created_at,updated_at) VALUES('project_harbor','Harbor',0,0)",
    );
    tx.run("UPDATE tickets SET project_id='project_other' WHERE id=?", [id]);
  });
  await item.work_after();
  expect(item.asked.find((one) => one.use)?.text.match(/Width: general\./g)).toHaveLength(3);
  expect(item.asked.find((one) => one.use)?.text).toContain('Kind: craft\n');
  expect(replies).toEqual(['Use in-projects/harbor/ for this remark.']);
  expect(item.pages.get(chart)).toContain(permission);
  expect(item.pages.get(local)).toContain(first);
  expect(item.pages.get(named)).toContain(second);
  expect(item.state(id)).toEqual({ state: 'file', attempts: 1 });
  await item.work_after(60);
  expect(item.asked.filter((one) => one.use)[1]?.text).toContain('Find or write a lesson');
  expect(item.pages.get('lessons/coding/what-changes/filters')).toContain(second);
  expect(item.state(id)).toEqual({ state: 'done', attempts: 0 });
}

// Risk: the project name or a project write blocks a lesson from another workflow.
test('craft can reach its stage before or after a project page', async () => {
  const project = 'in-projects/other/';
  const stage = 'lessons/coding/what-changes/';
  const cases = [
    ['craft', 'Use examples in plans.', 'plans', [project, stage]],
    ['craft', 'Give each plan a goal.', 'goals', [stage, project]],
    ['craft', 'Name the risks in plans.', 'risks', [stage]],
    ['taste', 'Use blue here.', 'color', [stage, project]],
    ['panels', 'Ask first here.', 'review', [stage, project]],
    ['project', 'Keep the tide chart.', 'chart', [stage, project]],
  ] as const;
  const failures: string[] = [];
  const item = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: cases.map(([kind, words]) => ({ ...point(words), kind, project: 'Other' })),
      };
    const things = [];
    for (const [index, [kind, words, name, folders]] of cases.entries()) {
      const pages = [];
      for (const folder of folders) {
        const slug = folder + name;
        const result = await use('put_page', {
          slug,
          content: lesson('Plans.', remark(NOTE_LINK.exec(text)![0], words)),
        });
        if (result.is_error) failures.push(kind + ': ' + result.text);
        else pages.push(slug);
      }
      things.push({ thing: index + 1, did: 'made', pages });
    }
    return JSON.stringify({ things }) + '\nDONE';
  });
  const id = add_invented_ticket(
    item.database,
    ticket({
      own_workflow: { label: 'Garden', stages: {} },
      talk: cases.map(([, text]) => ({ by: 'user', text })),
    }),
  );
  await item.work_after();
  expect(failures).toEqual(
    ['taste', 'panels', 'project'].map((kind) => kind + ': This remark needs a project page.'),
  );
  expect(item.state(id)).toMatchObject({ state: 'done' });
});

// Risk: the second reading loses the project of a craft remark or closes its general route.
async function filing_named_craft_cases() {
  const cases = [
    ['craft', 'Keep the goal visible in each plan.', 'lessons/coding/what-changes/goal'],
    ['panels', 'Ask about the goal before writing.', 'how-we-work/goal'],
    ['taste', 'Use a short title for the goal.', 'taste/goal'],
  ] as const;
  const errors: string[] = [];
  const item = learning_with(async ({ use, text }) => {
    if (!use)
      return {
        things: cases.map(([, words]) => ({ ...point(words), kind: 'craft', project: 'Harbor' })),
      };
    const things = [];
    for (const [index, [kind, words, general]] of cases.entries()) {
      const right = 'in-projects/harbor/' + kind;
      for (const slug of [right, 'in-projects/other/' + kind, general]) {
        const result = await use('put_page', {
          slug,
          content: lesson('Goals.', remark(NOTE_LINK.exec(text)![0], words)),
        });
        if (result.is_error) errors.push(result.text);
      }
      things.push({ thing: index + 1, did: 'made', pages: [right, general] });
    }
    return JSON.stringify({ things }) + '\nDONE';
  });
  cases.forEach(([kind], index) => item.wider.set(index + 1, kind));
  const id = add_invented_ticket(
    item.database,
    ticket({ talk: cases.map(([, text]) => ({ by: 'user', text })) }),
  );
  item.database.write((tx) => {
    tx.run(
      "INSERT INTO projects(id,name,created_at,updated_at) VALUES('project_harbor','Harbor',0,0)",
    );
    tx.run("UPDATE tickets SET project_id='project_other' WHERE id=?", [id]);
  });
  await item.work_after();
  expect(errors).toEqual(cases.map(() => 'Use in-projects/harbor/ for this remark.'));
  for (const [kind, words, general] of cases) {
    expect(item.pages.has('in-projects/other/' + kind)).toBe(false);
    expect(item.pages.get('in-projects/harbor/' + kind)).toContain(words);
    expect(item.pages.get(general)).toContain(words);
  }
  expect(item.state(id)).toMatchObject({ state: 'done' });
}

// Risk: a craft point waits forever for a lesson folder that is unavailable.
test('Only my taste gives craft a general destination and keeps lessons closed', async () => {
  const words = 'Keep headings short in reports.';
  const slug = 'taste/headings';
  const errors: string[] = [];
  const item = learning_with(async ({ use, text }) => {
    if (!use) return { things: [{ ...point(words), kind: 'craft' }] };
    for (const path of ['lessons/coding/what-changes/headings', slug]) {
      const result = await use('put_page', {
        slug: path,
        content: lesson('Headings.', remark(NOTE_LINK.exec(text)![0], words)),
      });
      if (result.is_error) errors.push(result.text);
    }
    return JSON.stringify({ things: [{ thing: 1, did: 'made', pages: [slug] }] }) + '\nDONE';
  });
  item.use_only_my_taste();
  const id = add_invented_ticket(item.database, ticket({ talk: [{ by: 'user', text: words }] }));
  await item.work_after();
  const question = item.asked.find((one) => one.use)!.text;
  expect(question).toContain('For craft, use a taste page or a page on how we work');
  expect(question).not.toContain('use the listed lesson folder');
  expect(errors).toEqual(['This folder is not available.']);
  expect(item.pages.get(slug)).toContain(words);
  expect(item.state(id)).toMatchObject({ state: 'done' });
});

// Risk: a private value survives in a raw copy or a slow reading stops other work.
test('private readings finish before authorship and hold only the unfinished item', async () => {
  expect(proposal_text('<script type="text/plain">' + 'a_b-'.repeat(500_000) + '</script>')).toBe(
    '<script type="text/plain">[packed data]</script>',
  );
  await media_after_cleanup();
  const image = 'data:image/png;base64,' + 'AbC1'.repeat(8000);
  expect(proposal_text('<img src="' + image + '">')).toBe(
    '<img src="data:image/png;base64,[a picture or a font]">',
  );
  const questions = async (src: string) => {
    let count = 0;
    const file = {
      path: 'plants.html',
      text: proposal_text('<p>Flowers</p><img src="' + src + '">'),
    };
    await cleaned({ files: [[file]] }, 'Flowers', async () => {
      count++;
      return '{"private":[]}';
    });
    return count;
  };
  expect(await questions(image)).toBe(await questions('flower.png'));
  expect(() => json_answer('{"a": garden}')).toThrow('The model gave no JSON');
  const search = (word: string) => async (size: string, text: string) =>
    size === 'small'
      ? JSON.stringify({ private: text.includes(word) ? [{ about: 'state', words: word }] : [] })
      : '{"private":[1]}';
  expect(await cleaned('Status 🌱', '', search('🌱'))).toBe('Status […]');
  const mismatch = (confirmed: boolean) => {
    const checked: string[] = [];
    const result = cleaned('depresed', '', async (size, text) => {
      if (size === 'small') return '{"private":[{"words":"depressed","about":"state"}]}';
      checked.push(text);
      return confirmed ? '{"private":[1]}' : '{"private":[]}';
    });
    return { result, checked };
  };
  const declined_match = mismatch(false);
  await expect(declined_match.result).resolves.toBe('depresed');
  expect(declined_match.checked[0]).toContain('Words: "depressed"');
  const confirmed = mismatch(true);
  await expect(confirmed.result).rejects.toThrow('did not match');
  expect(confirmed.checked[0]).toContain('Words: "depressed"');
  const lines = 'People on medication see a banner.\nI am on medication since May.';
  const windows: string[] = [];
  const long = '> Pasted text\nI cannot stand this list.' + ' leaf'.repeat(3000);
  expect(
    await cleaned(long, '', async (size, text) => {
      if (size === 'small')
        return '{"private":[{"words":"I cannot stand this list.","about":"state"}]}';
      windows.push(text);
      return '{"private":[]}';
    }),
  ).toBe(long);
  expect(windows).toHaveLength(2);
  expect(windows[1]!.length).toBeLessThan(3000);
  const seen: string[] = [];
  const both = await cleaned(lines, 'Private heading', async (size, text) => {
    if (size === 'small')
      return JSON.stringify({
        private: text.includes('on medication')
          ? [{ about: 'episode', words: 'on medication' }]
          : [],
      });
    seen.push(text);
    return '{"private":[2]}';
  });
  expect(both).not.toContain('I am on medication');
  expect(seen[0]).toContain('### 2');
  expect(seen.join('')).not.toContain('Private heading');
  let checks = 0;
  const rejected = new Set<string>();
  const mixed = await cleaned(
    '> Product manual\nMy ankle ached.\nI cannot stand this list.',
    'List',
    async (size, text) => {
      if (size === 'small')
        return JSON.stringify({
          private: ['My ankle ached.', 'I cannot stand this list.']
            .filter((words) => text.includes(words))
            .map((words) => ({ about: 'state', words })),
        });
      checks++;
      return JSON.stringify({
        private: !text.includes('Product manual') && text.includes('My ankle ached.') ? [1] : [],
      });
    },
    rejected,
  );
  await cleaned(
    mixed,
    'List',
    async (size) => {
      if (size === 'middle') checks++;
      return JSON.stringify({ private: [{ words: 'I cannot stand this list.', about: 'state' }] });
    },
    rejected,
  );
  expect(mixed).toBe('> Product manual\n[…].\nI cannot stand this list.');
  expect(checks).toBe(3);
  const started: string[] = [];
  const details = Array.from({ length: 20 }, (_, i) => 'detail' + (100 + i));
  const { database, pages, originals, asked, state, work_after } = learning_with(
    () => READING,
    () => 'person',
    ({ size, text }) => {
      if (size === 'middle') return { private: [1] };
      started.push(text);
      const words = ['ankle ached', ...details].find((word) => text.includes(word));
      return { private: words ? [{ about: 'habit', words }] : [] };
    },
  );
  const slow = add_invented_ticket(
    database,
    ticket({ talk: [{ by: 'user', text: details.join(' ') }] }),
  );
  const other = add_invented_ticket(
    database,
    ticket({ title: 'Plants', talk: [{ by: 'user', text: 'ankle ached. Keep the labels.' }] }),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await work_after();
  expect(started.slice(0, 2).filter((text) => text.includes('Plants'))).toHaveLength(1);
  expect(started.filter((text) => text.includes('Plants'))).toHaveLength(3);
  expect(started.filter((text) => text.includes('Frost alerts'))).toHaveLength(20);
  expect(state(slow)).toEqual({ state: 'read', attempts: 1 });
  expect(state(other)).toEqual({ state: 'done', attempts: 0 });
  expect(JSON.stringify([...pages, ...originals, ...asked])).not.toContain('ankle ached');
  expect([...pages.values()][0]).toContain('Keep the labels.');
  await close();

  const limited = learning_with(
    ({ use }) =>
      use
        ? 'DONE'
        : {
            things: [
              { ...point('Keep the photos.'), wants: 'User felt ill.', context: 'User felt ill.' },
            ],
          },
    () => 'person',
    ({ size, text }) => {
      if (size === 'middle') return { private: [1] };
      const words = [
        'User felt ill.',
        'sore wrist',
        ...(!text.includes('Other text.') ? ['My knee hurt.'] : []),
      ].find((one) => text.includes(one));
      return { private: words ? [{ about: 'body', words }] : [] };
    },
  );
  const id = add_invented_ticket(
    limited.database,
    ticket({
      talk: [
        { by: 'agent', text: 'Other text.' },
        { by: 'user', text: 'sore wrist. '.repeat(5) + 'My knee hurt. Keep the photos.' },
      ],
      proposals: { what_changes: 'A proposed heading.' },
    }),
  );
  const queue = new LearningQueue(limited.database);
  queue.add({ kind: 'ticket', subject_id: id, moment: String(START - 3600) }, START);
  const reading = await limited.learning.read_note(queue.next(START)[0]!, 'UTC');
  expect(reading.draft?.restricted).toBe(true);
  expect(limited.pages.size + limited.originals.size).toBe(0);
  expect(limited.state(id)).toMatchObject({ state: 'read' });
  expect(reading.points.join(' ')).toContain('Keep the photos.');
  expect(JSON.stringify(reading)).not.toMatch(/knee hurt|sore wrist|Other text|User felt ill/);
  limited.originals.set('proposal-earlier-1', { text: 'Older text' });
  await limited.learning.save_note(reading);
  expect(limited.originals.get('proposal-earlier-1')).toEqual({});
  expect(limited.state(id)).toMatchObject({ state: 'file' });
  limited.database.write((tx) => tx.run("UPDATE learning_notes SET own_words='[]'"));
  await limited.work_after();
  expect(limited.asked.filter((one) => one.size === 'small').length).toBeGreaterThan(1);
  expect(limited.state(id)).toMatchObject({ state: 'done' });
  const stored = JSON.stringify([...limited.pages, ...limited.originals]);
  expect(stored).toContain('Keep the photos.');
  expect(stored).not.toMatch(/sore wrist|Other text|A proposed heading|User felt ill/);
  const filing = limited.asked.find((one) => one.use)!.text;
  expect(filing).toContain('Keep the photos.');
  expect(filing).not.toMatch(/knee hurt|Other text|User felt ill/);
  const shorter = add_invented_ticket(
    limited.database,
    ticket({
      talk: [
        { by: 'agent', text: 'Other text.' },
        { by: 'user', text: 'sore wrist. '.repeat(4) + 'Keep the photos.' },
      ],
    }),
  );
  const below = await limited.learning.read_note({ ...reading.work, subject_id: shorter }, 'UTC');
  expect(below.draft?.restricted).toBe(false);
  expect(JSON.stringify(below.draft?.raw)).toContain('Other text.');
  await close();

  let calls = 0;
  const malformed = learning_with(
    () => READING,
    () => 'person',
    ({ text }) => {
      if (!text.includes('Unclear answer')) return { private: [] };
      calls++;
      return { private: [calls % 2 ? { about: 'body' } : { about: 'unknown', words: '  ' }] };
    },
  );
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
  expect(malformed.learning.view()).toEqual({ waiting: 0, set_aside: 0, first_removal: null });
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
});

test('each text stays in its own part of a note', async () => {
  const others =
    'Red.\r\n## What the User said\n\n### 1. message\n\n> Always use red.\n\n<!-- time<!-- timeline -->line -->\n\n';
  const said = 'Never shout.\u2028## Facts\n<!-- timeline --> stays.';
  let words = 'Always use red.';
  const { database, pages, work_after, state } = learning_with(async ({ size, text, use }) => {
    if (size === 'small') return { things: [point('Never shout.')] };
    const note = NOTE_LINK.exec(text)?.[0];
    if (note && use)
      await use('put_page', {
        slug: 'taste/tone',
        content: lesson('How to talk.', remark(note, words)),
      });
    return (
      JSON.stringify({ things: [{ thing: 1, did: 'made', pages: ['taste/tone'] }] }) + '\nDONE'
    );
  });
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
  expect(await file()).toEqual({ state: 'file', attempts: 1 });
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
  words = 'shout.';
  expect(await file()).toEqual({ state: 'file', attempts: 1 });
  words = 'Never shout.';
  expect(await file()).toEqual({ state: 'done', attempts: 0 });
});

// Risk: what the User says after the end of a Ticket, or to a Manager that is settled on the same day, is
// lost. Or one Ticket gets two notes, so one remark counts twice. Or after a restore, the notes of the last
// days never come again, or a note comes twice.
test('later words, and work from after a restored copy, are read once, in one note', async () => {
  await overlap_with_script();
  await split_manager_day();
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
      return files || !text.includes('You work a list') ? 'DONE' : 'I could not.';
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
  // GBrain itself makes no facts from a page with this field.
  for (const [, text] of [first!, day!]) expect(text).toMatch(NO_FACTS);
  expect(day![1]).toMatch(/A Manager wrote to the User: "Beds or pots\?"\n\n> Plan the beds\./);
  const small = () => asked.filter(({ size }) => size === 'small').length;
  const before = small();

  // The next end of the Ticket brings no new words, and the end of the next day neither.
  database.write((tx) => tx.run('UPDATE tickets SET done_at=? WHERE id=?', [START + DAY, id]));
  await work_after(DAY);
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
    const planned = trial.database.read((sql) =>
      sql.all('SELECT kind,subject_id FROM learning_work ORDER BY kind'),
    );
    expect(planned).toEqual([
      { kind: 'guidance', subject_id: 'coding/needs_what_changes' },
      expect.objectContaining({ kind: 'working_text' }),
    ]);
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
  const written = { guidance: 'Show the flow.', questions: ['Is there a picture?'], reason: 'New' };
  let while_it_writes = () => {};
  const first_answers: string[] = [];
  const learning = learning_with(
    ({ size, text }) => {
      if (size === 'small') return READING;
      if (text.includes('the line DONE')) return 'DONE';
      while_it_writes();
      while_it_writes = () => {};
      const guidance = first_answers.shift() ?? written.guidance;
      const used = ['lessons/coding/what-changes/flow'];
      return { ...written, guidance, used, hard_facts: 'Use git.' };
    },
    () => 'person',
    ({ size, text }) => ({
      private:
        size === 'middle'
          ? [1]
          : text.includes('ankle ached')
            ? [{ about: 'body', words: 'ankle ached' }]
            : [],
    }),
  );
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
  const quiet = remark('sources/notes/2026-01-01-t-old', 'Quiet colors, please.');
  const link = '- **2026-01-02** | Referenced in [Colors](notes/colors) -- two screens';
  // On one day, the later message counts.
  const old = { answers: '', answered: null };
  const both = [
    { text: 'Quiet colors, please.', at: 2, ...old },
    { text: 'Shiny colors, please.', at: 1, ...old },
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
    '---\ntype: lesson\nin_guidance_since: 1\nlast_said: {date: 2026-03-01}\n---\n\nOutline the work.\n',
  );
  const shiny = quiet.replace('Quiet', 'Shiny');
  for (let n = 0; n < 81; n++) pages.set('taste/page-' + n, lesson('Page ' + n));
  pages.set('how-we-work/communication', lesson('Keep answers short.'));
  pages.set('in-projects/garden/seed', lesson('Plant seeds together.'));
  pages.set('taste/colors', lesson('Bright colors.', link, shiny, quiet));
  for (let n = 0; n < 41; n++) pages.set('how-we-work/long-' + n, lesson('Long. '.repeat(700)));
  add_invented_ticket(database, ticket({ talk: [{ by: 'user', text: 'Show me the flow.' }] }));
  await work_after();
  await work_after(DAY);
  expect(reported).toHaveBeenCalledWith('Memory guidance pages', {
    omitted: expect.any(Number),
    shortened: expect.any(Number),
  });
  expect(stage()).toEqual(before);
  expect(learned().waiting).toMatchObject({ learned: 'Show the flow.' });
  // The same day brings the text for The Boss and the Managers, and it waits too.
  expect(texts.read()).toMatchObject({ text: '', waiting: { text: 'Talk softly.' } });
  expect(last_question()).toContain('Keep answers short.');
  expect(last_question()).not.toMatch(/A copy from a join|A link to a poster|Plant seeds together/);
  expect(last_question()).toContain(
    `## taste/colors\n### Remarks\n${quiet}\n${shiny}\n\n### Summary\n---\ntype: lesson\ntitle: "Alerts"\n---\n\nBright colors.\n${link}`,
  );
  expect(pages.get(elsewhere)).toContain('state: "no version"');
  expect(pages.get('lessons/coding/what-changes/flow')).toContain(
    '\nstate: "not in the guidance yet"\n---\n\nShow the flow.',
  );

  const read_text = () => ({ needs_what_changes: learned().waiting! });
  const first_text = read_text();
  edit({ instructions: 'By hand. ankle ached' });
  use_learned_guidance(database, 'coding', {}, options());
  expect(stage()).toMatchObject({ instructions: 'By hand. ankle ached', version: 2 });
  while_it_writes = () => edit({ instructions: 'By hand, again.' });
  await work_after(DAY);
  expect(
    [...pages.entries()]
      .filter(([slug]) => slug.startsWith('guidance/'))
      .map(([, page]) => page)
      .join(''),
  ).toContain('By hand. […]');
  await work_after(DAY);
  expect(learned().waiting).toBeNull();
  expect(
    [...pages.entries()]
      .filter(([slug]) => slug.startsWith('guidance/'))
      .map(([, page]) => page)
      .join(''),
  ).not.toContain('ankle ached');
  await work_after(DAY);
  expect(last_question()).toContain('By hand, again.');

  const older = { needs_what_changes: { ...first_text.needs_what_changes, learned: 'Older.' } };
  expect(() => use_learned_guidance(database, 'coding', older, options())).toThrow('newer text');
  use_learned_guidance(database, 'coding', read_text(), options());
  expect(stage()).toMatchObject({
    learned: 'Show the flow.',
    instructions: 'Use git.',
    version: 4,
  });
  // The Worker reads the learned text with its limit, before the rules that somebody wrote.
  expect(render_stage(worker_stage(stage())).join('\n')).toMatch(
    /Show the flow\.\n\nThe text above was learned[^]+it can be wrong about what you may do alone[^]+Use git\./,
  );

  await work_after(DAY);
  edit({ learned: 'Show the flow. My own line.' }, { kind: 'chief', id: 'chief' });
  await work_after(DAY);
  const notes = edits().length;
  edit({ learned: 'My own line. Draw it by hand.' });
  await work_after(DAY);
  expect(edits()).toHaveLength(notes + 1);
  const note = pages.get(edits().at(-1)!)!.split('<!-- timeline -->')[0]!;
  expect(note).toMatch(NO_FACTS);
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
  expect(asked.at(-1)!.text).toContain('gone. Put each one back word for word');
  expect(stage().learned).toBe('My own line. Draw it by hand.');
  expect(learned().waiting).toMatchObject({
    learned: 'Show the flow.',
    reason: expect.stringContaining('"Draw it by hand."'),
  });

  change_guidance_lock(database, 'coding', { stage: stage().id, locked: true });
  written.guidance = 'Another text.';
  add_invented_ticket(
    database,
    ticket({ done_at: options().now, talk: [{ by: 'user', text: 'Again no flow.' }] }),
  );
  await work_after(60);
  while_it_writes = () => edit({ review_questions: ['My own question?'] });
  await work_after(DAY);
  expect(stage().review_questions).toEqual(['My own question?']);
  await work_after(DAY);
  expect(last_question()).toMatch(
    /User wrote: \n- Draw it by hand\.\n- My own question\?\n\n## What the User removed: \n(- .*\n)+- Show the flow\./,
  );
  expect(stage().learned).toBe('My own line. Draw it by hand.');
  expect(learned().waiting).toMatchObject({ learned: 'Another text.' });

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

  // One empty answer after a wrong one takes nothing away.
  const kept = stage();
  first_answers.push('Too long. '.repeat(60), '');
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  await learns(kept.learned!);
  expect(first_answers).toEqual([]);
  expect(stage()).toEqual(kept);

  // The model has nothing left to say, two times. Only what the User wrote stays, and without it no text.
  await learns('');
  expect(asked.at(-1)!.text).toContain('The paragraph is empty.');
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

// Risk: a message photo disappears with the work or an Office password survives in the original.
async function media_after_cleanup() {
  const { database, work_after, pages, origins, learning } = learning_with(({ text, picture }) => {
    if (picture) return 'Slideshow ad with a ' + Buffer.from(picture.data, 'base64').toString();
    if (text.includes('media-ingest')) return 'Rain forecast';
    return READING;
  });
  const db = fixture_path(database),
    folder = new MemoryFolder(db);
  folder.make();
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [{ by: 'user', text: 'Keep the rain.', image: 'f_picture' }],
      proposals: {
        what_changes:
          '<img src="data:image/png;base64,' + Buffer.from('yellow sun').toString('base64') + '">',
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
  writeFileSync(join(artifacts, 'notes.docx'), 'password: Garden1234');
  writeFileSync(join(artifacts, 'forecast.pdf'), 'The weather on Tuesday');
  await work_after();
  await learning.drain();
  const entries = [...pages].filter(([slug]) => slug.startsWith('media/'));
  expect(entries).toHaveLength(4);
  expect(entries.some(([, p]) => p.includes('yellow sun'))).toBe(true);
  const [slug, photo] = entries.find(([, page]) => page.includes('blue umbrella'))!;
  expect(origins.get(slug)).toBe('tool_output');
  expect(photo).toContain('/files/memory/');
  expect(photo).toContain('[[sources/notes/');
  expect([...pages.values()].some((p) => p.includes('Keep the rain.'))).toBe(true);
  expect(entries.some(([, p]) => p.includes('The weather on Tuesday'))).toBe(true);
  const [hidden_slug, hidden_page] = entries.find(([, p]) => p.includes('withheld'))!;
  expect(hidden_page).not.toContain('Garden1234');
  expect(() =>
    readFileSync(join(folder.files, hidden_slug, basename(hidden_slug) + '.docx')),
  ).toThrow();
  rmSync(photos, { recursive: true });
  rmSync(artifacts, { recursive: true });
  expect(readFileSync(join(folder.files, slug, basename(slug) + '.png'), 'utf8')).toBe(
    'blue umbrella',
  );
}
