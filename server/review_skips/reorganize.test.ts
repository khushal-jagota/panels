import { expect, it, vi } from 'vitest';
import { ReviewSort } from './reorganize.ts';

// Two tabs can press before delivery returns. A late answer must not finish the next request.
it('shares a pending delivery and rejects a previous request after a retry', async () => {
  const sort = new ReviewSort();
  const delivery = Promise.withResolvers<boolean>();
  const send = vi.fn(() => delivery.promise);
  const first = sort.start(send);
  const duplicate = await sort.start(send);
  expect(send).toHaveBeenCalledTimes(1);
  delivery.resolve(false);
  expect(await first).toMatchObject({ id: duplicate.id, state: 'failed' });
  const retry = await sort.start(async () => true);
  expect(() => sort.pending(duplicate.id)).toThrow('no longer active');
  expect(sort.pending(retry.id).state).toBe('running');
});
