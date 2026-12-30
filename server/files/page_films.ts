import { randomUUID } from 'node:crypto';
import { statSync, type BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { declared_client } from '../client_versions/identity.ts';
import { admitCommand } from '../core/authority/intake.ts';
import type { AreaServices } from '../core/authority/register.ts';
import type { Database } from '../core/database/contracts.ts';
import { requestOrigin } from '../core/http/origin.ts';
import { sendFile } from '../core/http/static.ts';
import { FILE_PART_BYTES, type FilePart, type FilmLinks } from './contracts.ts';
import { is_picture } from './page_pictures.ts';
import { file_type } from './mime.ts';
import type { Films } from './film_copies.ts';

interface Page {
  expires: number;
  route: string;
  params: Record<string, string>;
  urls: Record<string, string>;
  files: Map<string, { file: string; version: string; mime: string }>;
}
const pages = new WeakMap<Database, Map<string, Page>>();
const prefix = '/files/page-films/';
const pictures = '/files/page-pictures/';
// Cleanup and refiling change the link count of a saved film without changing its bytes.
function film_version(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs].join(':');
}
const lifetime = 6 * 60 * 60 * 1000;
const origin = (request: FastifyRequest) =>
  declared_client(request.headers['x-panels-client'])?.kind === 'desktop'
    ? 'panels://app'
    : new URL(requestOrigin(request)).origin;

export function film_links(
  services: AreaServices,
  request: FastifyRequest,
  films: Films,
): FilmLinks | undefined {
  if (!films.size || services.identity(request).principal.kind !== 'owner') return;
  let active = pages.get(services.database);
  if (!active) pages.set(services.database, (active = new Map()));
  const now = Date.now();
  for (const [id, page] of active) {
    if (page.expires > now) break;
    active.delete(id);
  }
  const id = randomUUID();
  const page: Page = {
    expires: now + lifetime,
    route: request.routeOptions.url!,
    params: { ...(request.params as Record<string, string>) },
    urls: {},
    files: new Map(),
  };
  for (const [marker, file] of films) {
    const path = (is_picture(marker) ? pictures : prefix) + id + '/' + randomUUID();
    const version = film_version(statSync(file, { bigint: true }));
    page.files.set(path, { file, version, mime: file_type(marker).mime });
    page.urls[marker] = origin(request) + path;
  }
  active.set(id, page);
  return { id, urls: page.urls };
}

function page_for(services: AreaServices, request: FastifyRequest, id: string) {
  const page = pages.get(services.database)?.get(id);
  const reader = services.identity(request).principal;
  if (!page || page.expires <= Date.now() || reader.kind !== 'owner') return;
  services.database.read((sql) => admitCommand(sql, reader, 'GET', page.route, page.params, {}));
  return page;
}

export function frame_films(services: AreaServices, request: FastifyRequest) {
  const id = (request.query as Record<string, string>).films;
  return id ? Object.values(page_for(services, request, id)?.urls ?? {}) : [];
}

export function film_route(app: FastifyInstance, services: AreaServices) {
  for (const route of [prefix, pictures])
    app.get<{ Params: { page: string; film: string } }>(
      route + ':page/:film',
      { exposeHeadRoute: false },
      async (request, reply) => {
        const page = page_for(services, request, request.params.page);
        const found = page?.files.get(request.raw.url!);
        if (
          !found ||
          request.headers.range?.includes(',') ||
          (request.headers['sec-fetch-dest'] &&
            request.headers['sec-fetch-dest'] !== (route === pictures ? 'image' : 'video'))
        )
          return reply.code(404).send();
        const info = statSync(found.file, { bigint: true, throwIfNoEntry: false });
        if (!info || film_version(info) !== found.version) return reply.code(404).send();
        reply
          .header('x-content-type-options', 'nosniff')
          .header('content-security-policy', "sandbox; default-src 'none'");
        await sendFile(request, reply, found.file, {
          mime: found.mime,
          cache: 'private, no-store',
          precompressed: true,
          singleRange: true,
        });
      },
    );
}

export function show_films(html: string, links?: FilmLinks) {
  if (!links) return html;
  return html.replace(
    /panels-film:[a-f0-9-]{36}\.[a-z0-9]+/g,
    (marker) => links.urls[marker] ?? marker,
  );
}

/** Older clients need the inline version. Read only the interval covered by this part. */
export async function film_part(
  services: AreaServices,
  request: FastifyRequest,
  part: FilePart,
  films: Films,
  read: () => Promise<string>,
) {
  if (!films.size) return part;
  const query = request.query as Record<string, string>;
  const start = Number(query.panels_file_part);
  if (query.page_films === '1' && services.identity(request).principal.kind === 'owner') {
    if (!start) part.films = film_links(services, request, films);
    return part;
  }
  const html = await read();
  const pieces: Buffer[] = [];
  let size = 0;
  const add = (bytes: Buffer) => {
    const from = Math.max(0, start - size),
      to = Math.min(bytes.length, start + FILE_PART_BYTES - size);
    if (to > from) pieces.push(bytes.subarray(from, to));
    size += bytes.length;
  };
  let cursor = 0;
  for (const match of html.matchAll(/panels-film:[a-f0-9-]{36}\.[a-z0-9]+/g)) {
    const file = films.get(match[0]);
    if (!file) continue;
    add(
      Buffer.from(
        html.slice(cursor, match.index) + 'data:' + file_type(match[0]).mime + ';base64,',
      ),
    );
    cursor = match.index + match[0].length;
    const count = statSync(file).size;
    const length = 4 * Math.ceil(count / 3);
    const from = Math.max(0, start - size),
      to = Math.min(length, start + FILE_PART_BYTES - size);
    if (to > from) {
      const offset = Math.floor(from / 4) * 3;
      const handle = await open(file);
      try {
        const bytes = Buffer.alloc(Math.min(count, Math.ceil(to / 4) * 3) - offset);
        await handle.read(bytes, 0, bytes.length, offset);
        pieces.push(Buffer.from(bytes.toString('base64').slice(from % 4, (from % 4) + to - from)));
      } finally {
        await handle.close();
      }
    }
    size += length;
  }
  add(Buffer.from(html.slice(cursor)));
  return { ...part, base64: Buffer.concat(pieces).toString('base64'), size };
}
