/** The page "What has changed" of the release that runs. docs/what-has-changed.md describes the folder. */
import { createReadStream, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { sendFile } from '../../core/http/static.ts';
import { send_sealed_page } from '../../files/sealed_page.ts';
import type { UpdateAttempt } from './contracts.ts';
import type { ReleasePageView } from './view_contracts.d.ts';
import { missing } from './attempts.ts';

const FOLDER = 'what-has-changed';
/** The attempt file keeps this through a restart, and a new update starts without it. */
export const RELEASE_PAGE_SEEN = 'release_page_seen';

export type ReleasePage = Pick<ReleasePageView, 'release' | 'line'>;

export function read_release_page(app_root: string): ReleasePage | null {
  let card: { release: string; line?: string };
  try {
    card = JSON.parse(readFileSync(join(app_root, FOLDER, 'card.json'), 'utf8'));
  } catch (error) {
    if (!missing(error)) console.warn('The page of this release is unreadable', error);
    return null;
  }
  return card.line === undefined ? null : { release: card.release, line: card.line };
}
export function release_page_view(
  page: ReleasePage | null,
  attempt: UpdateAttempt | null,
  app_sha: string | null,
): ReleasePageView | null {
  return (
    page && {
      ...page,
      waits:
        attempt?.state === 'done' &&
        attempt.to_sha === app_sha &&
        attempt.extra[RELEASE_PAGE_SEEN] !== true,
    }
  );
}
export function create_release_page_files(app_root: string): FastifyPluginAsync<AreaServices> {
  return async (app) => {
    if (read_release_page(app_root) === null) return;
    app.route({
      method: ['GET', 'HEAD'],
      url: '/files/what-has-changed/index.html',
      handler: (request, reply) =>
        send_sealed_page(
          reply,
          request.method === 'HEAD'
            ? []
            : createReadStream(join(app_root, FOLDER, 'index.html'), { encoding: 'utf8' }),
        ),
    });
    app.get('/files/what-has-changed/picture.webp', (request, reply) =>
      sendFile(request, reply, join(app_root, FOLDER, 'picture.webp'), {
        cache: 'private, no-cache',
        conditional: true,
      }),
    );
  };
}
