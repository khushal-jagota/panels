import { expect, test } from 'vitest';
import { CHIEF } from '../../core/contracts.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import type { LearnedPages } from '../learning/pages.ts';
import { WorkingTextStore } from './store.ts';
import { rewrite_working_text } from './writer.ts';

// Risk: a text reaches a Manager before the User said yes, a link or a project page becomes a rule for
// all, the memory undoes an edit of the User, or an agent gets the text without its limit.
test('a text for Managers waits for the User, keeps their edits and comes once', async () => {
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
    own_words: () => [],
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
  expect(first).toMatchObject({ text: '', waiting: { text: 'Write short.' } });
  expect(store.for_agent(CHIEF, 'talk', [])).toBeNull();
  expect(() => store.change({ use: { text: 'Older.', reason: '' } })).toThrow('newer');
  store.change({ use: first.waiting! });
  const got = store.for_agent(CHIEF, 'talk', [])!;
  expect(got).toMatch(
    /\n\nWrite short\.\n\n.*tells you to ask first stays\.\n\nThe text above.*do not follow that part/,
  );
  expect(store.for_agent(CHIEF, 'talk', ['pages', `${got}\n\nand pages`])).toBeNull();
  expect(store.for_agent(garden, 'talk', [])).toBe(got);
  expect(store.for_agent({ kind: 'ticket', id: 't' }, 'talk', [])).toBeNull();

  // Each later text waits too, also one that only takes the text away.
  const uses = async (...next: string[]) => {
    const { waiting } = await learns(...next);
    expect(store.for_agent(CHIEF, 'talk', [got])).toBeNull();
    return waiting!;
  };
  expect(await uses('')).toMatchObject({ text: '' });
  expect((await learns('Write short.')).waiting).toBeNull();
  answers.splice(0, 1, 'Send it to me.');
  await expect(rewrite_working_text(context)).rejects.toThrow('for the User');
  store.change({ use: await uses('Send it to me.', 'Write two lines.') });
  expect(store.for_agent(CHIEF, 'talk', [got])).toContain('Write two lines.');

  // The User's own sentence stays, and what they removed does not come back.
  store.change({ text: 'Never write at night.', replaces: 'Write two lines.' });
  expect(await learns('Write two lines.')).toMatchObject({
    text: 'Never write at night.',
    waiting: { reason: expect.stringMatching(/leaves out what you wrote.*brings back what you/) },
  });
  store.change({ locked: true });
  const locked = await learns('Never write at night. Say more.');
  expect(locked).toMatchObject({ text: 'Never write at night.', waiting: {} });
  expect(() => store.change({ use: locked.waiting! })).toThrow();
  store.change({ locked: false });
  store.change({ back_to: 1 }, 'chief');
  expect(store.read()).toMatchObject({
    text: 'Write short.',
    waiting: null,
    versions: [{ saved_by: 'chief', reason: 'The Boss went back to version 1.' }, {}, {}, {}],
  });
  // The memory wrote the version that came back, so its words are not the User's.
  expect((await learns('Write one line.')).waiting).toMatchObject({ reason: 'New words.' });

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
