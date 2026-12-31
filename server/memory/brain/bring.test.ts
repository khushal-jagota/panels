import { search_answer } from './stage_results.ts';
import { expect, test, vi } from 'vitest';
import type { Talk } from '../contracts.ts';
import { bring_pages } from './bring.ts';

// Risk: slow cards cost the agent the pages that it can have.
test('slow cards leave the pages, and an unsure GBrain brings nothing', async () => {
  let pages = [{ slug: 'lessons/red', display: 'Red buttons', synopsis: 'Only for a loss.' }];
  const copy = { slug: 'guidance/design/review', source_id: 'default' };
  const evidence = { ...copy, slug: copy.slug + '/evidence' };
  const named = { ...copy, slug: 'guidance/design/evidence' };
  const named_overall = { ...named, slug: named.slug + '/evidence' };
  const foreign = { ...copy, source_id: 'other' };
  const result = search_answer({
    text: JSON.stringify([copy, foreign, evidence, named, named_overall]),
    notices: [],
    is_error: false,
  });
  expect(JSON.parse(result.text)).toEqual([foreign, evidence, named_overall]);
  let cards_fail = false;
  const asked: [string, any][] = [];
  const ask = async (name: string, input: unknown) => {
    asked.push([name, input]);
    if (name === 'context_pack' && cards_fail) throw new Error('too slow');
    const answer = name === 'context_pack' ? { text: 'THE CARDS' } : { pages };
    return { is_error: false, text: JSON.stringify(answer), notices: [] };
  };
  const talk: Talk = {
    conversation_id: 'c',
    moment: 'message',
    turns: ['1', '2', '3', '4', '5'].map((text) => ({ by: 'user', text })),
    brought: ['an old page'],
    brought_today: [],
  };
  for (const [asks_first, command] of [
    [undefined, `\`echo '{"query":"short texts"}' | panels memory use search\``],
    [true, '`panels memory use search --input-json FILE`'],
  ] as const)
    expect((await bring_pages(ask, { ...talk, asks_first }, true))!.text).toContain(command);
  asked.length = 0;
  expect((await bring_pages(ask, talk, true))!.text).toMatch(
    /^Check GBrain first.*idea-ingest.*\[From the memory\].*THE CARDS/s,
  );
  expect((await bring_pages(ask, talk, true))!.text).not.toMatch(/paid lookup/i);
  expect(asked[1]).toEqual(['context_pack', { entities: ['lessons/red'], session_id: 'c' }]);
  cards_fail = true;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const alone = await bring_pages(ask, talk, true);
  expect(alone).toMatchObject({ pages: 1, text: expect.stringContaining('Only for a loss.') });
  expect(logged).toHaveBeenCalledOnce();
  logged.mockRestore();
  pages = [];
  asked.length = 0;
  expect(await bring_pages(ask, talk, false)).toMatchObject({
    pages: 0,
    text: expect.stringContaining('query for questions'),
  });
  expect(asked).toEqual([
    [
      'volunteer_context',
      {
        window: 'user: 2\nuser: 3\nuser: 4\nuser: 5',
        prior_context: 'an old page',
        session_id: 'c',
      },
    ],
  ]);

  pages = Array.from({ length: 43 }, (_, i) => ({
    slug: 'in-projects/garden/plant-' + i,
    display: 'Plant ' + i,
    synopsis: 'From GBrain',
  }));
  cards_fail = false;
  for (const moment of ['start', 'after_compaction'] as const) {
    asked.length = 0;
    const result = await bring_pages(ask, { ...talk, project_id: 'project_garden', moment }, true);
    expect(result?.pages).toBe(43);
    expect(result?.text.includes('agent-written notes do not override records')).toBe(
      moment === 'start',
    );
    expect(result?.text.includes('read the full compiled truth')).toBe(moment === 'start');
    expect(asked.map(([name]) => name)).toEqual(['volunteer_context', 'context_pack']);
    expect(asked[1]![1].entities).toEqual(pages.map((page) => page.slug));
  }
});
