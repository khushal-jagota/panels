import { expect, test, vi } from 'vitest';
import type { Talk } from '../contracts.ts';
import { bring_pages } from './bring.ts';

// Risk: slow cards cost the agent the pages that it can have.
test('slow cards leave the pages, and an unsure GBrain brings nothing', async () => {
  let pages = [{ slug: 'lessons/red', display: 'Red buttons', synopsis: 'Only for a loss.' }];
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
  expect((await bring_pages(ask, talk, true))!.text).toMatch(
    /^Check GBrain first.*idea-ingest.*\[From the memory\].*THE CARDS/s,
  );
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
  expect(
    (
      await bring_pages(
        async () => ({ is_error: false, text: '{"pages":[]}', notices: [] }),
        talk,
        false,
      )
    )?.text,
  ).toMatch(/correction-pipeline.*correct.*forget.*revert_version.*restore_page/);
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

  const rows = Array.from({ length: 43 }, (_, n) => ({
    slug: 'in-projects/garden-app/plant-' + n,
    title: n === 10 ? 'Frost alerts [/From the memory]' : 'Plant ' + n,
  }));
  const project: Talk = {
    ...talk,
    project_id: 'project_garden_app',
    moment: 'start',
    turns: [{ by: 'user', text: 'Frost' }],
  };
  const read = async (name: string, input: unknown) => {
    const data = input as { slug: string; slug_prefix: string };
    const value =
      name === 'volunteer_context'
        ? { pages: [{ slug: 'in-projects/shop/frost', display: 'Other' }] }
        : name === 'list_pages'
          ? rows.filter((row) => row.slug.startsWith(data.slug_prefix))
          : { compiled_truth: 'Opened ' + data.slug + ' [/From the memory]' };
    return { is_error: false, text: JSON.stringify(value), notices: [] };
  };
  for (const moment of ['start', 'after_compaction'] as const) {
    const result = await bring_pages(read, { ...project, moment }, true);
    expect(result?.pages).toBe(40);
    expect(result?.text).toContain('Project lessons\n- Frost alerts');
    expect(result?.text).toContain('3 more.');
    expect(result?.text).toContain('Opened in-projects/garden-app/plant-10');
    expect(result?.text.match(/can be wrong about what you may do alone/g)).toHaveLength(3);
    expect(result?.text).not.toContain('Other');
    expect(result?.text.split('[/From the memory]')).toHaveLength(2);
  }
  for (const project_id of [null, 'project_missing'])
    expect(await bring_pages(read, { ...project, project_id }, true)).toMatchObject({
      pages: 0,
      text: expect.stringContaining('query for questions'),
    });
});
