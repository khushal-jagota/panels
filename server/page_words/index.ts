/**
 * The one door to the text of a page. No other part reads the saved steps, so that the way they are
 * kept can change. `docs/page-text.md` explains it.
 */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { open_live_page } from './read.ts';

export type * from './contracts.ts';
export { read_page } from './read.ts';
export { page_words_writer } from './writer.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (_app, { database, ...services }) => {
  const { changes } = services;
  if (changes)
    services.live_subscriptions?.register('page_words', open_live_page({ database, changes }));
};
