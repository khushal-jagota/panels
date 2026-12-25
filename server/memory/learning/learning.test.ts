import { dirname } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { OWNER } from '../../core/contracts.ts';
import type { Database } from '../../core/database/index.ts';
import { fixture, fixture_path } from '../../tests/ticket_fixture.ts';
import {
  change_guidance_lock,
  read_worker_type_learning,
  save_worker_type_definition,
  use_learned_guidance,
} from '../../worker_settings/service.ts';
import { read_definition } from '../../worker_types/store.ts';
import type { AgentWork } from '../agents/agents.ts';
import type { MemoryService } from '../service.ts';
import { Learning } from './learning.ts';
import {
  add_invented_ticket,
  INVENTED_MANAGER,
  type InventedTicket,
} from './testing/invented_work.ts';

const DAY = 86_400;
const START = Date.UTC(2026, 2, 2, 12) / 1000;
const READING = { note: { liked: [], disliked: [], problems: [] }, pasted: [], slowed: [] };
type Asked = Omit<AgentWork, 'signal'>;

let close: () => Promise<void> = async () => {};
afterEach(() => close());
/** The learning with its real queue and records. The pages are a map, and each test plays the models. */
function learning_with(answer: (asked: Asked) => unknown) {
  const database: Database = fixture();
  const pages = new Map<string, string>();
  const asked: Asked[] = [];
  let now = START;
  const page = (slug: string) => pages.get(slug);
  const memory = {
    ready: { only_my_taste: false, time_zone: 'UTC', on_since: START - DAY },
    use_for_learning: async (name: string, input: Record<string, string>) => {
      const reply = (value: unknown, is_error = false) => ({
        is_error,
        text: JSON.stringify(value),
        notices: ['a notice for an agent'],
      });
      if (name === 'put_page') pages.set(input.slug!, input.content!);
      if (name === 'get_page')
        return page(input.slug!) === undefined
          ? reply({ code: 'page_not_found' }, true)
          : reply({ content: page(input.slug!), revision: 'r' });
      if (name === 'list_pages')
        return reply(
          [...pages.keys()]
            .filter((slug) => slug.startsWith(input.slug_prefix ?? input.type!))
            .map((slug) => ({ slug })),
        );
      return reply({});
    },
    run_agent: async (work: Asked) => {
      asked.push(work);
      const value = answer(work);
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return { text, input_tokens: 1, output_tokens: 1 };
    },
    keep_file: async () => {},
    check_links: async () => [],
  } as unknown as MemoryService;
  const learning = new Learning({
    database,
    db_path: fixture_path(database),
    server_url: '',
    one_shot_children: {} as never,
    memory,
    now: () => new Date(now * 1000),
    announce: () => {},
  });
  close = async () => {
    vi.useRealTimers();
    await learning.close();
  };
  vi.useFakeTimers();
  learning.start();
  return {
    database,
    pages,
    asked,
    options: () => ({ now, database_parent: dirname(fixture_path(database)) }),
    /** Lets the time go by and does all the work that is due then. */
    async work_after(seconds = 0) {
      now += seconds;
      await vi.advanceTimersByTimeAsync(60_000);
    },
    state: (id: string) =>
      database.read((sql) =>
        sql.get('SELECT state,attempts FROM learning_work WHERE subject_id=?', [id]),
      ),
  };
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

// Risk: words of somebody else become a lesson about the User, or a note gets lost because an agent
// could not work. An agent that could not work still ends with an answer.
test('a note has only the words of the User, and work that failed is done later', async () => {
  let agent_works = false;
  const { database, pages, asked, work_after, state } = learning_with(({ size, text }) => {
    if (size === 'middle') return agent_works ? 'Filed.\n\nDONE' : 'I could not write a file.';
    return text.includes('Frost alerts')
      ? {
          ...READING,
          pasted: [
            // A model changes the order and the spaces, and copies only one end right.
            { message: 1, starts: 'Never cut', ends: 'hedges.' },
            { message: 1, starts: 'Always add', ends: 'add tables.' },
            { message: 2, starts: 'Say what', ends: 'they do.' },
          ],
        }
      : { ...READING, slowed: ['The key for git was missing.'] };
  });
  const id = add_invented_ticket(
    database,
    ticket({
      talk: [
        { by: 'manager', text: 'The User told me that they hate exclamation marks.' },
        {
          by: 'user',
          text: 'My cousin wrote: Always add\ntables. I do not agree. Aunt: Never cut hedges. No.',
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
  const said = note![1].split('<!-- timeline -->')[0]!;
  expect(said).toMatch(
    /not their view:\s+> > Always add\n> > tables\.\s+> I do not agree\. Aunt:\s[^>]*not their view:\s+> > Never cut hedges\.\s+> No\./,
  );
  expect(said).toMatch(
    /version 1, model model-a, 2026-03-02\n[^>]+uncertain[^>]+\n\n> Say what to do\./,
  );
  expect(asked.find(({ size }) => size === 'middle')!.text).toContain('marked as uncertain');
  expect(said).not.toMatch(/^>.*exclamation marks|Good now/m);
  expect(
    database.read((sql) => sql.get('SELECT stage,slowed_down FROM tickets WHERE id=?', [quiet])),
  ).toEqual({ stage: 'done', slowed_down: '["The key for git was missing."]' });

  expect(state(id)).toEqual({ state: 'file', attempts: 1 });
  agent_works = true;
  await work_after(60);
  expect(state(id)).toEqual({ state: 'done', attempts: 0 });
  expect(asked.filter(({ size }) => size === 'small')).toHaveLength(2);
});

// Risk: an agent changes what a Worker reads before the User agreed, changes a locked text, takes the
// edit of another agent for the taste of the User, or undoes an edit with an older text.
test('learned guidance waits for the User, keeps what they locked, and reads their edits', async () => {
  const written = { guidance: 'Show the flow.', questions: ['Is there a picture?'], reason: 'New' };
  let while_it_writes = () => {};
  const { database, pages, asked, work_after, options } = learning_with(({ size, text }) => {
    if (size === 'small') return READING;
    if (text.includes('the line DONE')) return 'DONE';
    while_it_writes();
    while_it_writes = () => {};
    return { ...written, used: ['lessons/coding/what-changes/flow'], hard_facts: 'Use git.' };
  });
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
      { ...options(), change: { by } },
      stored,
    );
  };
  const last_question = () =>
    asked.findLast(({ text }) => text.startsWith('You rewrite the guidance'))!.text;
  const edits = () => [...pages.keys()].filter((slug) => slug.startsWith('sources/notes/'));
  const before = stage();
  pages.set(
    'lessons/coding/what-changes/flow',
    '---\ntype: lesson\nlast_said:\n  date: 2026-03-01\n  version: 1\n---\n\nShow the flow.\n',
  );
  pages.set('taste/_merged/old', '---\ntype: taste\n---\n\nA copy from a join.\n');
  add_invented_ticket(database, ticket({ talk: [{ by: 'user', text: 'Show me the flow.' }] }));
  await work_after();
  await work_after(DAY);
  expect(stage()).toEqual(before);
  expect(learned().waiting).toMatchObject({ learned: 'Show the flow.' });
  expect(last_question()).not.toContain('A copy from a join.');

  edit({ instructions: 'By hand.' });
  use_learned_guidance(database, 'coding', options());
  expect(stage()).toMatchObject({ instructions: 'By hand.', version: 2 });
  while_it_writes = () => edit({ instructions: 'By hand, again.' });
  await work_after(DAY);
  await work_after(DAY);
  expect(learned().waiting).toBeNull();
  await work_after(DAY);
  expect(last_question()).toContain('By hand, again.');

  use_learned_guidance(database, 'coding', options());
  expect(stage()).toMatchObject({
    learned: 'Show the flow.',
    instructions: 'Use git.',
    version: 4,
  });

  await work_after(DAY);
  edit({ learned: 'Show the flow. My own line.' }, { kind: 'chief', id: 'chief' });
  await work_after(DAY);
  const notes = edits().length;
  edit({ learned: 'My own line. Draw it by hand.' });
  await work_after(DAY);
  expect(edits()).toHaveLength(notes + 1);
  const note = pages.get(edits().at(-1)!)!.split('<!-- timeline -->')[0]!;
  expect(note).toMatch(/wrote\n\n> Draw it by hand\.\n\n### The User removed\n\n> Show the flow\./);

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
});
