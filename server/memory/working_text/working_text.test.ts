import { expect, test } from 'vitest';
import { CHIEF } from '../../core/contracts.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import type { LearnedPages } from '../learning/pages.ts';
import { WorkingTextStore } from './store.ts';
import { rewrite_working_text } from './writer.ts';

// Risk: a text never reaches a Manager, a link or a project page becomes a rule for all, or the memory
// undoes an edit of the User.
test('a text for Managers waits for one yes, then goes live by itself, keeps the edits of the User and comes once', async () => {
  const database = fixture();
  database.write((tx) =>
    tx.run(
      `INSERT INTO managers(id,title,manager_backend,manager_model,created_at,updated_at)
       VALUES('m_garden','Garden','claude','a-model',0,0)`,
    ),
  );
  let now = 0;
  const store = new WorkingTextStore(database, () => new Date((now += 1000)));
  const remark = (words: string) =>
    `---\ntype: taste\ntitle: "One"\n---\n\nA point.\n\n<!-- timeline -->\n\n- **2026-01-01** | [[sources/notes/2026-01-01-chief]] — "${words}" [Source: User, chat, 2026-01-01]\n`;
  const all = new Map([
    ['taste/short', remark('Keep it short.')],
    ['taste/links/posts', remark('A link.')],
    ['how-we-work/questions', remark('Ask one thing.')],
    ['in-projects/garden/beds', remark('Only roses.')],
  ]);
  const answers: string[] = [];
  const asked: string[] = [];
  const context = {
    database,
    store,
    pages: {
      list: async (_type: string, folder: string) =>
        [...all.keys()].filter((slug) => slug.startsWith(folder)),
      read: async (slugs: string[]) => slugs.map((slug) => ({ slug, content: all.get(slug)! })),
    } as unknown as LearnedPages,
    ask: async (question: string) => {
      asked.push(question);
      const text = answers.length > 1 ? answers.shift() : answers[0];
      return JSON.stringify({ text, reason: 'New words.' });
    },
  };
  const learns = async (...next: string[]) => {
    answers.splice(0, answers.length, ...next);
    expect(await rewrite_working_text(context)).toBe(true);
    return store.read();
  };
  const garden = { kind: 'manager', id: 'm_garden' } as const;
  database.write((tx) =>
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,identity_environment_variables,created_at) VALUES('talk','codex','/w','full',0,'[]',0)",
    ),
  );
  let sequence = 0;
  const gets = (text: string) =>
    database.write((tx) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
        'talk',
        ++sequence,
        'prompt',
        JSON.stringify({ content: [{ text }], memory_pages: 0 }),
        0,
      ]),
    );

  // Nothing is new, so there is no text.
  expect(await learns('')).toEqual({ text: '', locked: false, waiting: null, versions: [] });
  const first = await learns('Write short.');
  expect(asked.at(-1)).toMatch(
    /## The skill panels-chief-of-staff\n[^]*"Keep it short\."[^]*"Ask one thing\."/,
  );
  expect(asked.at(-1)).not.toMatch(/"A link\."|"Only roses\."/);
  // The first text waits for the yes of the User, and nobody gets it before.
  expect(first).toMatchObject({ text: '', waiting: { text: 'Write short.' }, versions: [] });
  store.use_free();
  expect(store.read()).toEqual(first);
  expect(store.for_agent(CHIEF, 'talk', [])).toBeNull();
  store.change({ use: first.waiting! });
  expect(store.read()).toMatchObject({ text: 'Write short.', waiting: null });
  const got = store.for_agent(CHIEF, 'talk', [])!;
  expect(got).toContain('\n\nWrite short.\n\n');
  expect(got).not.toMatch(/ask first|do not follow/);
  expect(store.for_agent(CHIEF, 'talk', ['pages', `${got}\n\nand pages`])).toBeNull();
  expect(store.for_agent(garden, 'talk', [])).toBe(got);
  expect(store.for_agent({ kind: 'ticket', id: 't' }, 'talk', [])).toBeNull();

  // Each later text goes live too, also one that only takes the text away.
  expect(await learns('')).toMatchObject({ text: '', waiting: null });
  expect((await learns('Write short.')).versions).toHaveLength(3);
  answers.splice(0, 1, 'Send it to me.');
  await expect(rewrite_working_text(context)).rejects.toThrow('for the User');
  await learns('Send it to me.', 'Write two lines.');
  expect(store.for_agent(CHIEF, 'talk', [got])).toContain('Write two lines.');

  // The User's own sentence stays, and what they removed does not come back.
  store.change({ text: 'Never write at night.', replaces: 'Write two lines.' });
  expect(await learns('Write two lines.')).toMatchObject({
    text: 'Never write at night.',
    waiting: { reason: expect.stringMatching(/leaves out what you wrote.*brings back what you/) },
  });
  store.use_free();
  expect(store.read()).toMatchObject({ text: 'Never write at night.', waiting: {} });
  store.change({ locked: true });
  const locked = await learns('Never write at night. Say more.');
  expect(locked).toMatchObject({ text: 'Never write at night.', waiting: {} });
  expect(() => store.change({ use: locked.waiting! })).toThrow();
  store.use_free();
  expect(store.read().waiting).toEqual(locked.waiting);
  store.change({ locked: false });
  store.use_free();
  expect(store.read()).toMatchObject({ text: 'Never write at night. Say more.', waiting: null });
  store.change({ back_to: 1 });
  expect(store.read()).toMatchObject({ text: 'Write short.', waiting: null });
  // The memory wrote the version that came back, so its words are not the User's.
  const { waiting } = await learns('Write one line.');
  expect(waiting).toMatchObject({ reason: 'New words.' });
  store.use_free();
  expect(store.read()).toMatchObject({ text: 'Write short.', waiting });
  expect(() => store.change({ use: { text: 'Older.', reason: '' } })).toThrow('newer');
  store.change({ use: waiting! });
  expect((await learns('Write short.')).text).toBe('Write short.');

  // The User changes the first text instead of a plain yes. Only their own words are theirs.
  const own = new WorkingTextStore(fixture(), () => new Date(1000));
  own.save_learned(own.read(), { text: 'Write short. Ask first.', reason: 'New.' });
  own.change({ text: 'Write short. Ask late.', replaces: '' });
  expect(own.read()).toMatchObject({
    text: 'Write short. Ask late.',
    waiting: null,
    versions: [{ saved_by: 'owner' }, { saved_by: 'memory', text: 'Write short. Ask first.' }],
  });

  // Somebody edits while the model writes.
  const seen = store.read();
  store.change({ text: '', replaces: 'Write short.' });
  expect(store.save_learned(seen, { text: 'Late.', reason: '' })).toBe(false);
  // The agent got the text long ago or before a compaction, so nothing says that it still has it.
  expect(store.for_agent(garden, 'talk', [])).toBeNull();
  gets(got);
  const gone = store.for_agent(garden, 'talk', [])!;
  expect(gone).toContain('does not count any more');
  gets(gone);
  expect(store.for_agent(garden, 'talk', [])).toBeNull();
  database.write((tx) => tx.run("UPDATE managers SET settled=1 WHERE id='m_garden'"));
  gets(got);
  expect(store.for_agent(garden, 'talk', [])).toBeNull();
});
