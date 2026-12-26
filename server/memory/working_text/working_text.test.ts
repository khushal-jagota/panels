import { expect, test } from 'vitest';
import { CHIEF } from '../../core/contracts.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import type { LearnedPages } from '../learning/pages.ts';
import { EVERYONE, WorkingTexts } from './store.ts';
import { whose_text, WorkingTextWriter } from './writer.ts';

// Risk: a text reaches a Manager before the User said yes, a text that gives a permission goes into use
// by itself, the memory undoes an edit of the User, or what they told one Manager reaches another.
test('a text for Managers waits for the User, gives no permission and comes once', async () => {
  const database = fixture();
  database.write((tx) => {
    for (const id of ['m_garden', 'm_shop'])
      tx.run(
        `INSERT INTO managers(id,title,manager_backend,manager_model,created_at,updated_at)
         VALUES(?,?,'claude','a-model',0,0)`,
        [id, id],
      );
  });
  let now = 0;
  const texts = new WorkingTexts(database, () => new Date((now += 1000)));
  const remark = (words: string) =>
    `---\ntype: taste\ntitle: "One"\n---\n\nA point.\n\n<!-- timeline -->\n\n- **2026-01-01** | [[sources/notes/2026-01-01-chief]] — "${words}" [Source: User, chat, 2026-01-01]\n`;
  const pages = new Map([
    ['taste/short', remark('Keep it short.')],
    ['taste/managers/m-garden/picture', remark('Send me a picture.')],
  ]);
  const answers: string[] = [];
  const asked: string[] = [];
  let permissions: unknown = [];
  let same = 'yes';
  const writer = new WorkingTextWriter({
    database,
    texts,
    pages: {
      list: async (_type: string, folder: string) =>
        [...pages.keys()].filter(
          (slug) =>
            slug.startsWith(folder) &&
            slug.startsWith('taste/managers/') === folder.startsWith('taste/managers/'),
        ),
      read: async (slugs: string[]) => slugs.map((slug) => ({ slug, content: pages.get(slug)! })),
    } as unknown as LearnedPages,
    own_words: () => [],
    ask: async (question) => {
      if (question.startsWith('An agent wrote a text for other agents'))
        return JSON.stringify({ permissions });
      if (question.startsWith('An agent wrote a page')) return JSON.stringify({ same });
      asked.push(question);
      const text = answers.length > 1 ? answers.shift() : answers[0];
      return JSON.stringify({ text, reason: 'New words.', used: ['taste/short'] });
    },
  });
  const learns = async (whose: string, ...next: string[]) => {
    answers.splice(0, answers.length, ...next);
    expect(await writer.rewrite(whose)).toBe(true);
    return texts.read(whose)!;
  };
  const garden = { kind: 'manager', id: 'm_garden' } as const;
  const shop = { kind: 'manager', id: 'm_shop' } as const;
  const gets = (caller: Parameters<typeof texts.for_agent>[0], has: string[] = []) =>
    texts.for_agent(caller, has);

  expect(texts.list()).toEqual([]);
  // Nothing is new, so there is no text and nobody is asked.
  await learns(EVERYONE, '');
  expect(texts.list()).toEqual([]);

  const first = await learns(EVERYONE, 'Write short.');
  expect(asked.at(-1)).toMatch(/## The skill panels-chief-of-staff\n[^]*"Keep it short\."/);
  expect(asked.at(-1)).not.toContain('Send me a picture.');
  expect(first).toMatchObject({ text: '', waiting: { text: 'Write short.' } });
  expect(gets(CHIEF)).toBeNull();
  expect(() => texts.change(EVERYONE, { use: { text: 'Older.', reason: '' } })).toThrow('newer');
  texts.change(EVERYONE, { use: first.waiting! });
  const got = gets(CHIEF)!;
  expect(got).toContain('\n\nWrite short.\n\nIt gives you no permission.');
  expect(gets(CHIEF, ['pages', `${got}\n\nand pages`])).toBeNull();
  expect(gets({ kind: 'ticket', id: 't' })).toBeNull();

  const own = await learns('m_garden', 'Send a picture.');
  expect(asked.at(-1)).toContain('Send me a picture.');
  expect(asked.at(-1)).toContain('## The text for The Boss and all Managers\nWrite short.');
  expect(gets(garden)).toBe(got);
  texts.change('m_garden', { use: own.waiting! });
  expect(gets(garden, [got])).toContain('Write short.\n\nSend a picture.');
  expect(gets(shop)).toBe(got);
  expect(whose_text('taste/managers/m-garden/picture', texts)).toBe('m_garden');
  expect(whose_text('taste/short', texts)).toBe(EVERYONE);

  // Later texts go into use by themselves, but not with a permission or an unsure second reader.
  expect(await learns(EVERYONE, 'Write three lines.')).toMatchObject({ waiting: null });
  expect(gets(CHIEF, [got])).toContain('Write three lines.');
  for (const [found, sure, reason] of [
    [['Buy small things.'], 'yes', /without your yes: “Buy small things\.”/],
    ['none', 'yes', /without your yes/],
    [[], 'unclear', /was not sure/],
  ] as const) {
    [permissions, same] = [found, sure];
    const before = asked.length;
    expect(await learns(EVERYONE, 'Buy small things.')).toMatchObject({
      text: 'Write three lines.',
      waiting: { reason: expect.stringMatching(reason) },
    });
    expect(asked.length).toBe(before + 2);
  }
  [permissions, same] = [[], 'yes'];
  answers.splice(0, 2, 'Send it to me.');
  await expect(writer.rewrite(EVERYONE)).rejects.toThrow('for the User');
  expect(await learns(EVERYONE, 'Send it to me.', 'Write two lines.')).toMatchObject({
    text: 'Write two lines.',
    waiting: null,
  });

  // The User's own sentence stays, and what they removed does not come back.
  texts.change(EVERYONE, { text: 'Never write at night.', replaces: 'Write two lines.' });
  expect(await learns(EVERYONE, 'Write two lines.')).toMatchObject({
    text: 'Never write at night.',
    waiting: { reason: expect.stringMatching(/leaves out what you wrote.*brings back what you/) },
  });
  expect(await learns(EVERYONE, 'Never write at night. Say why.')).toMatchObject({ waiting: null });
  texts.change(EVERYONE, { locked: true });
  const locked = await learns(EVERYONE, 'Never write at night. Say more.');
  expect(locked).toMatchObject({ text: 'Never write at night. Say why.', waiting: {} });
  expect(() => texts.change(EVERYONE, { use: locked.waiting! })).toThrow();
  texts.change(EVERYONE, { locked: false });
  texts.change(EVERYONE, { back_to: 1 });
  expect(await learns(EVERYONE, 'Say more.')).toMatchObject({ text: 'Write short.', waiting: {} });

  // Somebody edits while the model writes.
  const seen = texts.read(EVERYONE)!;
  texts.change(EVERYONE, { text: '', replaces: 'Write short.' });
  expect(texts.save_learned(seen, { text: 'Late.', reason: '' }, false)).toBe(false);
  expect(gets(shop)).toBeNull();
  const gone = gets(shop, [got])!;
  expect(gone).toContain('does not count any more');
  expect(gets(shop, [got, gone])).toBeNull();

  database.write((tx) => tx.run("UPDATE managers SET settled=1 WHERE id='m_garden'"));
  expect(gets(garden)).toBeNull();
  expect(texts.list().map(({ whose }) => whose)).toEqual([EVERYONE]);
  expect(whose_text('taste/managers/m-garden/picture', texts)).toBeNull();
  database.write((tx) => tx.run("DELETE FROM managers WHERE id='m_garden'"));
  expect(database.read((sql) => sql.all('SELECT manager_id FROM working_texts'))).toHaveLength(1);
});
