// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { stabilizeWorkspaceRail } from '../src/lib/workspaceRail';
import { savedEntry, seamColourOf } from '../src/lib/avatars/avatars.svelte';
import type { AvatarsResponse } from '../../server/managers/contracts';

describe('avatar index lookup and workspace rail stabilization', () => {
  it('resolves manager avatars via WeakMap index and handles response updates cleanly', () => {
    const first = {
      chief: {
        avatar: { character: 'bear', eyes: 'dots' },
        colour: 'blue',
        avatar_default: { character: 'bear', eyes: 'dots' },
        colour_default: 'blue',
      },
      managers: [
        {
          id: 'm_1',
          avatar: { character: 'bear', eyes: 'dots' },
          colour: 'green',
          avatar_default: { character: 'bear', eyes: 'dots' },
          colour_default: 'green',
          black_and_white: false,
        },
        {
          id: 'm_2',
          avatar: { character: 'cat', eyes: 'dots' },
          colour: 'red',
          avatar_default: { character: 'cat', eyes: 'dots' },
          colour_default: 'red',
          black_and_white: true,
        },
      ],
    } as unknown as AvatarsResponse;

    expect(seamColourOf(null, first)).toBe('blue');
    expect(seamColourOf('m_1', first)).toBe('green');
    expect(seamColourOf('m_2', first)).toBe('red');
    expect(seamColourOf('missing', first)).toBeNull();
    expect(savedEntry(first, { kind: 'manager', id: 'm_2' })?.black_and_white).toBe(true);

    const updated = {
      ...first,
      managers: [
        {
          ...first.managers[0],
          colour: 'amber',
        },
      ],
    } as unknown as AvatarsResponse;
    expect(seamColourOf('m_1', updated)).toBe('amber');
    expect(seamColourOf('m_2', updated)).toBeNull();
  });

  it('preserves card order across active and settled items in stabilizeWorkspaceRail', () => {
    const previous = {
      chief: { id: 'chief', title: 'The Boss' },
      chiefGroups: [{ key: 'working', label: 'Working', cards: [{ id: 'c2' }, { id: 'c1' }] }],
      items: [
        {
          id: 'm_1',
          title: 'Manager 1',
          groups: [{ key: 'working', label: 'Working', cards: [{ id: 't2' }, { id: 't1' }] }],
          tickets: [],
        },
      ],
      settledItems: [
        {
          id: 's_1',
          title: 'Settled 1',
          groups: [{ key: 'done', label: 'Done', cards: [{ id: 'd2' }, { id: 'd1' }] }],
          tickets: [],
        },
      ],
    } as any;
    const next = {
      chief: { id: 'chief', title: 'The Boss' },
      chiefGroups: [{ key: 'working', label: 'Working', cards: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] }],
      items: [
        {
          id: 'm_1',
          title: 'Manager 1',
          groups: [{ key: 'working', label: 'Working', cards: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] }],
          tickets: [],
        },
      ],
      settledItems: [
        {
          id: 's_1',
          title: 'Settled 1',
          groups: [{ key: 'done', label: 'Done', cards: [{ id: 'd1' }, { id: 'd2' }] }],
          tickets: [],
        },
      ],
    } as any;

    const stabilized = stabilizeWorkspaceRail(next, previous);
    expect(stabilized.chiefGroups[0].cards.map((c: any) => c.id)).toEqual(['c2', 'c1', 'c3']);
    expect(stabilized.items[0].groups[0].cards.map((c: any) => c.id)).toEqual(['t2', 't1', 't3']);
    expect(stabilized.settledItems[0].groups[0].cards.map((c: any) => c.id)).toEqual(['d2', 'd1']);
  });
});
