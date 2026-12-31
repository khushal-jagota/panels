import { bothNames } from '../shared/renamedHeaders.ts';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { pack_page } from '../cli/pack_page.ts';
import { requestOrigin } from '../core/http/origin.ts';
import type { AreaServices } from '../core/authority/register.ts';
import { FILM_MARKERS, film_marker, type Films } from './film_copies.ts';
import { withoutHome } from '../shared/offlinePage.ts';
import { page_references } from './cli/links.ts';
import { file_type, is_playlist, PART_OF_A_PAGE } from './mime.ts';
import { PACKED_BYTES } from './closed_page/configuration.ts';

export const wants_offline_page = (services: AreaServices, request: FastifyRequest) =>
  request.method === 'GET' &&
  request.headers['x-regular-staff-offline'] === '1' &&
  services.identity(request).principal.kind === 'owner';

/** Use the author's source, before the viewer adds its frame and temporary media links. */
export async function offline_page(
  request: FastifyRequest,
  reply: FastifyReply,
  source: string,
  files: Films | ((path: string) => string) = new Map(),
) {
  const address = request.url.split('?')[0]!;
  const missing = new Set<string>();
  const large = new Set<string>();
  const home = requestOrigin(request);
  const clean = (text: string) => withoutHome(text, home, () => missing.add('saved media'));
  let html = clean(source);
  let room = PACKED_BYTES;
  const read = async (path: string, limit: number) => {
    try {
      if (is_playlist(path) || !PART_OF_A_PAGE.test(file_type(path).mime)) return null;
      const info = await stat(path);
      if (!info.isFile()) return null;
      if (info.size > Math.min(limit, room)) return 'too_large' as const;
      room -= info.size;
      const bytes = await readFile(path);
      return /\.(css|html?|js|svg)$/i.test(path) ? Buffer.from(clean(bytes.toString())) : bytes;
    } catch {
      return null;
    }
  };
  if (typeof files === 'function') {
    const below = address.startsWith('/files/chief/') ? 3 : 4;
    html = await pack_page(
      async (needed, limit) => {
        try {
          return await read(
            files(needed.split('/').slice(below).map(decodeURIComponent).join('/')),
            limit,
          );
        } catch {
          return null;
        }
      },
      address,
      html,
      missing,
      { most: PACKED_BYTES, too_large: large },
    );
  } else {
    // Any local files left in a saved copy were unavailable when the page was kept.
    for (const reference of page_references('/files/chief/page.html', html))
      missing.add(reference.link);
    const pieces: string[] = [];
    let start = 0;
    for (const match of html.matchAll(FILM_MARKERS)) {
      const file = files.get(film_marker(match[1]!));
      const bytes = file ? await read(file, room) : null;
      pieces.push(html.slice(start, match.index));
      if (Buffer.isBuffer(bytes))
        pieces.push('data:' + file_type(match[0]).mime + ';base64,' + bytes.toString('base64'));
      else {
        (bytes === 'too_large' ? large : missing).add(file ? basename(file) : 'saved media');
        pieces.push('data:,');
      }
      start = match.index + match[0].length;
    }
    html = pieces.join('') + html.slice(start);
  }
  const names = (items: Set<string>) =>
    [...items]
      .slice(0, 3)
      .map((item) => basename(item).slice(0, 60))
      .join(', ') + (items.size > 3 ? ' and more' : '');
  const warning = [
    missing.size && 'Unavailable files: ' + names(missing) + '.',
    large.size && 'Too large to include: ' + names(large) + '.',
  ]
    .filter(Boolean)
    .join(' ');
  return reply
    .header('cache-control', 'no-store')
    .header('content-security-policy', 'sandbox')
    .header('x-content-type-options', 'nosniff')
    .header('content-disposition', 'attachment')
    .headers(bothNames({ 'x-regular-staff-offline': encodeURIComponent(warning || 'complete') }))
    .type('text/plain; charset=utf-8')
    .send('\uFEFF' + html);
}
