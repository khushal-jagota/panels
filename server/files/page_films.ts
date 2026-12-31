import { APP_ORIGINS, appOrigin, EARLIEST_APP_SCHEME } from '../shared/appAddress.ts';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { declared_client } from '../client_versions/identity.ts';
import { admitCommand } from '../core/authority/intake.ts';
import type { AreaServices } from '../core/authority/register.ts';
import type { Database } from '../core/database/contracts.ts';
import { requestOrigin } from '../core/http/origin.ts';
import { file_version, sendFile } from '../core/http/static.ts';
import { FILE_PART_BYTES, file_part_start, type FilePart, type FilmLinks } from './contracts.ts';
import { is_picture } from './page_pictures.ts';
import { file_type } from './mime.ts';
import { FILM_MARKERS, film_marker, type Films } from './film_copies.ts';

interface Page {
  desktop: boolean;
  expires: number;
  route: string;
  params: Record<string, string>;
  urls: Record<string, string>;
  files: Map<string, { file: string; version: string; mime: string }>;
}
const pages = new WeakMap<Database, Map<string, Page>>();
const prefix = '/files/page-films/';
const pictures = '/files/page-pictures/';
const lifetime = 6 * 60 * 60 * 1000;
const markers_in = (html: string) =>
  new Set([...html.matchAll(FILM_MARKERS)].map(([, name]) => film_marker(name!)));
function origin(request: FastifyRequest): string {
  const client = declared_client(request.headers['x-regular-staff-client']);
  return client?.kind === 'desktop'
    ? appOrigin(client.address_scheme ?? EARLIEST_APP_SCHEME)
    : new URL(requestOrigin(request)).origin;
}

export function film_links(
  services: AreaServices,
  request: FastifyRequest,
  films: Films,
  html?: string,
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
  const home = origin(request);
  const page: Page = {
    desktop: APP_ORIGINS.includes(home),
    expires: now + lifetime,
    route: request.routeOptions.url!,
    params: { ...(request.params as Record<string, string>) },
    urls: {},
    files: new Map(),
  };
  const named = html === undefined ? null : markers_in(html);
  for (const [marker, file] of films) {
    if (named && !named.has(marker)) continue;
    const path = (is_picture(marker) ? pictures : prefix) + id + '/' + randomUUID();
    const info = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!info?.isFile()) continue;
    const version = file_version(info);
    page.files.set(path, { file, version, mime: file_type(marker).mime });
    page.urls[marker] = home + path;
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
        // Electron checks the resource type before its relay changes the destination to empty.
        const destination = request.headers['sec-fetch-dest'];
        const relay =
          page?.desktop &&
          destination === 'empty' &&
          declared_client(request.headers['x-regular-staff-client'])?.kind === 'desktop';
        if (
          !found ||
          request.headers.range?.includes(',') ||
          (destination && !relay && destination !== (route === pictures ? 'image' : 'video'))
        )
          return reply.code(404).send();
        const opened = await open(found.file, 'r').catch(() => null);
        if (!opened) return reply.code(404).send();
        try {
          const info = await opened.stat({ bigint: true });
          if (file_version(info) !== found.version) return reply.code(404).send();
          reply
            .header('x-content-type-options', 'nosniff')
            .header('content-security-policy', "sandbox; default-src 'none'");
          await sendFile(request, reply, found.file, {
            mime: found.mime,
            cache: 'private, no-store',
            precompressed: true,
            opened,
          });
        } finally {
          await opened.close();
        }
      },
    );
}

export function show_films(html: string, links?: FilmLinks) {
  if (!links) return html;
  return html.replace(
    FILM_MARKERS,
    (marker, name: string) => links.urls[film_marker(name)] ?? marker,
  );
}

/** Older clients need the inline version. Read only the interval covered by this part. */
export async function film_part(
  services: AreaServices,
  request: FastifyRequest,
  part: FilePart,
  films: Films,
  read: () => Promise<string>,
  closed: boolean,
) {
  if (!films.size) return part;
  const query = request.query as Record<string, string>;
  const start = Number(file_part_start(query));
  const owner = services.identity(request).principal.kind === 'owner';
  const no_frame = closed && !part.closed;
  if (
    no_frame &&
    (!owner || declared_client(request.headers['x-regular-staff-client'])?.kind !== 'desktop')
  )
    return part;
  if (!no_frame && query.page_films === '1' && owner) {
    if (!start) part.films = film_links(services, request, films, await read());
    return part;
  }
  let html = await read();
  // The earlier Mac app does not declare a closed frame. Give it only our own player markup.
  if (no_frame) {
    const named = markers_in(html);
    html = [...named]
      .filter((marker) => films.has(marker))
      .map((marker) =>
        is_picture(marker)
          ? '<img style="max-width:100%" src="' + marker + '">'
          : '<video controls style="max-width:100%" src="' + marker + '"></video>',
      )
      .join('');
    if (!html) return part;
  }
  const pieces: Buffer[] = [];
  let size = 0;
  const add = (bytes: Buffer) => {
    const from = Math.max(0, start - size),
      to = Math.min(bytes.length, start + FILE_PART_BYTES - size);
    if (to > from) pieces.push(bytes.subarray(from, to));
    size += bytes.length;
  };
  let cursor = 0;
  for (const match of html.matchAll(FILM_MARKERS)) {
    const file = films.get(film_marker(match[1]!));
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
