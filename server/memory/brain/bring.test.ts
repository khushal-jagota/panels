import { expect, test, vi } from 'vitest';
import type { Talk } from '../contracts.ts';
import { bring_pages } from './bring.ts';

// Risk: a notice behind GBrain's answer, or slow cards, costs the agent the pages that it can have.
test('slow cards leave the pages, and an unsure GBrain brings nothing', async () => {
  let pages = [{ slug: 'lessons/red', display: 'Red buttons', synopsis: 'Only for a loss.' }];
  let cards_fail = false;
  const asked: [string, any][] = [];
  const ask = async (name: string, input: unknown) => {
    asked.push([name, input]);
    if (name === 'context_pack' && cards_fail) throw new Error('too slow');
    const answer = name === 'context_pack' ? { text: 'THE CARDS' } : { pages };
    return { is_error: false, text: `${JSON.stringify(answer)}[gbrain notice x kind=y]\nRead me.` };
  };
  const talk: Talk = {
    conversation_id: 'c',
    moment: 'message',
    turns: ['1', '2', '3', '4', '5'].map((text) => ({ by: 'user', text })),
    brought: ['an old page'],
  };
  expect((await bring_pages(ask, talk, true))!.text).toMatch(/^\[From the memory\].*THE CARDS/s);
  expect(asked[1]).toEqual(['context_pack', { entities: ['lessons/red'], session_id: 'c' }]);
  cards_fail = true;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const alone = await bring_pages(ask, talk, true);
  expect(alone).toMatchObject({ pages: 1, text: expect.stringContaining('Only for a loss.') });
  expect(logged).toHaveBeenCalledOnce();
  logged.mockRestore();
  pages = [];
  asked.length = 0;
  expect(await bring_pages(ask, talk, false)).toBeNull();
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
});
