import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createDatabaseFromSeed, type ApplicationSchemaSeed } from '../core/database/index.ts';
import type { LiveFrame } from '../live_updates/contracts.ts';
import { write_markdown, type PageDocument, type PageThings } from '../shared/page_blocks/index.ts';
import { START_OF_PAGE, page_schema, type PageSave } from '../shared/page_steps/index.ts';
import {
  seeded_random,
  words_in,
  write_at_random,
  type RandomHome,
} from '../shared/page_steps/testing/random_writing.ts';
import type { Act, Change, Written } from '../things/index.ts';
import { page_words_writer, read_page, type PageWordsData } from './index.ts';
import { open_live_page } from './read.ts';
import { saves_after } from './saves.ts';

const things: PageThings = {
  name_of: ({ id }) => id,
  address_of: ({ kind, id }) => `#/docs/${kind}/${id}`,
  read_address: () => null,
};
const viewer = { kind: 'person', id: 'person_1' } as const;
const folder = mkdtempSync(join(tmpdir(), 'page-words-'));
const schema = JSON.parse(
  readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
) as ApplicationSchemaSeed;
const database = createDatabaseFromSeed(join(folder, 'home.sqlite'), schema, () => {});
afterAll(() => {
  database.close();
  rmSync(folder, { recursive: true });
});
const writer = page_words_writer({ database, now: () => 7, things: () => things });
let acts = 0;
beforeEach(() =>
  database.write((tx) => {
    tx.run('DELETE FROM page_word_saves');
    tx.run('DELETE FROM page_word_copies');
  }),
);

function write(...changes: Omit<Change<PageWordsData>, 'number'>[]): Written<PageWordsData> {
  const act: Act = { id: `act_${++acts}`, by: { who: viewer, for_whom: null } };
  return database.write((tx) =>
    writer.write(
      tx,
      act,
      changes.map((change, number) => ({ ...change, number })),
    ),
  );
}
const change = (
  wants: PageWordsData,
  place?: string,
  page = 'page_1',
): Omit<Change<PageWordsData>, 'number'> => ({
  writer: 'page_words',
  about: [{ kind: 'page', id: page, field: 'words' }],
  saw: place === undefined ? null : { place },
  wants,
});
const read = (place?: string, page = 'page_1') =>
  database.read((sql) => read_page(sql, viewer, page, place));
const text_of = (document: PageDocument): string => write_markdown(document, things);

test('the home keeps each word of random writing, also of agents that saw an older text', () => {
  for (let seed = 1; seed <= 15; seed++) {
    const random = seeded_random(seed);
    const page = `page_${seed}`;
    const first = '# One. two. three.\n\nfour. five. six.\n\n- seven. eight.\n- nine. ten.\n';
    write(change({ markdown: first }, START_OF_PAGE, page));
    const places = [START_OF_PAGE, read(undefined, page)!.place];
    const from_agents: string[] = [];
    let taken_out_by_agents: string[] = [];
    const home: RandomHome = {
      save: (_author, sent) => {
        const { stopped } = write(change({ sent }, undefined, page));
        if (stopped.size > 0) {
          expect(stopped.get(0)!.is).toBe('changed_since');
          return false;
        }
        places.push(read(undefined, page)!.place);
        if (random() < 0.3) {
          const place = places[Math.floor(places.length * (1 - random() * 0.3))]!;
          const saw = read(place, page)!;
          const text = text_of(saw.document);
          const old = text.match(/\w+\./)?.[0];
          const words = [`a${from_agents.length}.`, `b${from_agents.length}.`];
          const markdown = `${old ? text.replace(old, words[0]!) : words[0]}\n${words[1]}\n`;
          if (write(change({ markdown }, place, page)).stopped.size === 0) {
            from_agents.push(...words);
            if (old) taken_out_by_agents = [...taken_out_by_agents, old];
          }
        }
        return true;
      },
      since: (place) => database.read((sql) => saves_after(sql, page, place))!,
      page: (place) => page_schema.nodeFromJSON(read(place, page)!.document),
    };
    const { written, taken_out, windows } = write_at_random(home, {
      seed,
      edits: 40,
      sync: seed % 2 ? 0.3 : 0.05,
    });
    const now = home.page();
    for (const window of windows) expect(window.toJSON(), page).toEqual(now.toJSON());
    const words = words_in(now);
    const gone = new Set([...taken_out, ...taken_out_by_agents]);
    const lost = [...written, ...from_agents].filter(
      (word) => !gone.has(word) && !words.includes(word),
    );
    expect({ page, lost }).toEqual({ page, lost: [] });
    const ids: unknown[] = [];
    now.descendants(({ attrs }) => void ('id' in attrs && ids.push(attrs.id)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(null);
  }
});

test('an old place shows the old text, with and without a copy near it', () => {
  const texts = new Map<string, string>();
  let place = START_OF_PAGE;
  for (let count = 0; count < 120; count++) {
    write(change({ markdown: `Line ${count}\n\nOther ${count} words\n` }, place));
    const page = read()!;
    place = page.place;
    texts.set(place, text_of(page.document));
  }
  expect(
    database.read((sql) => sql.all('SELECT last_step FROM page_word_copies')).length,
  ).toBeGreaterThan(0);
  for (const [at, text] of texts) expect(text_of(read(at)!.document)).toBe(text);
  expect(read('unknown')).toBeNull();
});

test('an agent changes only its lines, and never a line that somebody changed since', () => {
  write(change({ markdown: 'First line.\n\nSecond line here.\n\nThird line.\n' }, START_OF_PAGE));
  const saw = read()!;
  const ids = saw.document.content.map(({ attrs }) => attrs!.id);
  write(change({ replace: 'First line', with: 'My first line' }, saw.place));

  const other = write(change({ replace: 'Second line', with: 'The second line' }, saw.place));
  expect(other.stopped.size).toBe(0);
  const now = read()!;
  expect(text_of(now.document)).toBe('My first line.\n\nThe second line here.\n\nThird line.\n');
  expect(now.document.content.map(({ attrs }) => attrs!.id)).toEqual(ids);
  expect(other.lines).toMatchObject([
    { about: [{ kind: 'page', id: 'page_1', field: 'words' }], after: { place: now.place } },
  ]);

  const markdown = 'A first line.\n\nSecond line here.\n\nNew third line.\n';
  const late = write(change({ markdown }, saw.place));
  expect(late.stopped.get(0)).toEqual({ is: 'changed_since', now: { place: now.place } });
  expect(read()).toEqual(now);
});

test('an agent takes out no space that Markdown does not show', () => {
  const line_texts = (page: string): string[] => {
    const lines: string[] = [];
    page_schema
      .nodeFromJSON(read(undefined, page)!.document)
      .descendants((node) => void (node.isTextblock && lines.push(node.textContent)));
    return lines;
  };
  for (let seed = 1; seed <= 40; seed++) {
    const random = seeded_random(seed);
    const page = `page_${seed}`;
    write(change({ markdown: 'One. two.\n\n- three. four.\n- five.\n' }, START_OF_PAGE, page));
    // The random words stand between spaces, also at the ends of a line.
    write_at_random(
      {
        save: (_author, sent) => write(change({ sent }, undefined, page)).stopped.size === 0,
        since: (place) => database.read((sql) => saves_after(sql, page, place))!,
        page: (place) => page_schema.nodeFromJSON(read(place, page)!.document),
      },
      { seed, edits: 25, sync: 0.5 },
    );
    const before = line_texts(page);
    const words = before.join(' ').match(/\w+\./g)!;
    const word = words[Math.floor(random() * words.length)]!;
    const now = read(undefined, page)!;
    if (text_of(now.document).split(word).length !== 2) continue;
    expect(write(change({ replace: word, with: 'new.' }, now.place, page)).stopped.size).toBe(0);
    expect(line_texts(page), page).toEqual(before.map((line) => line.replace(word, 'new.')));
  }
});

test('a new text goes in as it is, whatever stood there', () => {
  const random = seeded_random(3);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const some_words = () =>
    Array.from({ length: 1 + Math.floor(random() * 6) }, () =>
      pick(['red', 'blue', '**bold**', 'green', 'old', '[out](https://example.com)', 'new']),
    ).join(' ');
  const block = (depth = 0): string => {
    const nested = () =>
      depth > 1
        ? some_words()
        : [some_words(), ...Array.from({ length: pick([0, 0, 1, 2]) }, () => block(depth + 1))]
            .join('\n\n')
            .replaceAll('\n', '\n   ');
    return pick([
      some_words,
      some_words,
      () => `## ${some_words()}`,
      () => Array.from({ length: pick([1, 2, 3]) }, () => `1. ${nested()}`).join('\n'),
      () => Array.from({ length: pick([1, 2, 3]) }, () => `*  ${nested()}`).join('\n'),
      () => `- [${pick([' ', 'x'])}] ${some_words()}`,
      () => `> ${some_words()}\n>\n> ## ${some_words()}`,
      () => `\`\`\`\n${some_words()}\n${some_words()}\n\`\`\``,
      () => `| ${pick(['a', 'b'])} | b |\n| --- | --- |\n| ${pick(['a', 'b'])} | ${some_words()} |`,
      () => '---',
    ])();
  };
  const blocks = Array.from({ length: 6 }, () => block());
  for (let round = 0; round < 200; round++) {
    const at = Math.floor(random() * blocks.length);
    pick([
      () => blocks.splice(at, 1, block()),
      () => blocks.splice(at, 0, block()),
      () => blocks.splice(at, blocks.length > 2 ? 2 : 0),
      () => blocks.unshift(...blocks.splice(at, 1)),
      () => blocks.splice(at, 1, blocks[at]!.replace(/red|old/, 'grey')),
    ])();
    const markdown = blocks.join('\n\n');
    const { stopped } = write(change({ markdown }, read()!.place));
    expect(stopped.size).toBe(0);
    const wanted = `wanted_${round}`;
    write(change({ markdown }, START_OF_PAGE, wanted));
    expect(text_of(read()!.document), markdown).toBe(text_of(read(undefined, wanted)!.document));
  }
});

test('changes that belong together go in together or not at all', () => {
  write(change({ markdown: 'One.\n' }, START_OF_PAGE));
  const before = read()!;
  const both = { together: 'pair' };
  const { stopped, lines } = write(
    { ...change({ replace: 'One', with: 'Two' }, before.place), ...both },
    { ...change({ replace: 'Not there', with: 'x' }, before.place), ...both },
    change({ markdown: 'Alone.\n' }, START_OF_PAGE, 'page_2'),
  );
  expect([...stopped.keys()]).toEqual([0, 1]);
  expect(lines.map((line) => line.change)).toEqual([2]);
  expect(read()).toEqual(before);
});

test('a window gets the page once, and then only the saves that it does not have', async () => {
  write(change({ markdown: 'One.\n' }, START_OF_PAGE));
  const listeners = new Set<() => void>();
  const open = open_live_page({
    database,
    changes: {
      subscribe: (callback) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
    },
  });
  const subscribe = (params: Record<string, string>) => {
    const frames: [string, unknown][] = [];
    const sink = {
      write: (frame: LiveFrame | null) => {
        if (frame) frames.push([frame.event, JSON.parse(frame.data)]);
        return true;
      },
      drain: async () => {},
      end: () => frames.push(['ended', null]),
      on_closed: () => {},
    };
    const client = { kind: 'browser', device_id: 'tab', version: '1' } as never;
    const request = { id: 's', conversation_id: null, params, client, who: viewer };
    return { frames, handle: open(request, sink) as { close(): void } };
  };
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  const old = read()!;
  const first = subscribe({ page: 'page_1' });
  const back = subscribe({ page: 'page_1', place: START_OF_PAGE });
  const older = subscribe({ page: 'page_1', from: START_OF_PAGE });
  const lost = subscribe({ page: 'page_1', place: 'from another home' });
  await settled();
  expect(first.frames).toEqual([['page', old]]);
  expect(lost.frames).toEqual(first.frames);
  expect(older.frames).toEqual([['page', read(START_OF_PAGE)], back.frames[0]]);
  expect(back.frames[0]![1]).toMatchObject([{ by: { who: viewer, for_whom: null } }]);
  expect((back.frames[0]![1] as PageSave[]).at(-1)!.id).toBe(old.place);

  write(change({ replace: 'One', with: 'Two' }, old.place));
  for (const listener of listeners) listener();
  for (const listener of listeners) listener();
  await settled();
  const [name, saves] = first.frames[1] as [string, PageSave[]];
  expect([name, saves.at(-1)!.id]).toEqual(['saves', read()!.place]);
  expect(first.frames).toHaveLength(2);
  for (const { handle } of [first, back, older, lost]) handle.close();
  expect(listeners.size).toBe(0);
});
