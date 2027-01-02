import { bothNames } from '../shared/renamedHeaders.ts';
import { offline_page, wants_offline_page } from '../files/offline_page.ts';
import { setImmediate } from 'node:timers/promises';
import { film_links, film_part, film_route, frame_films, show_films } from './page_films.ts';
import { film_folder, kept_films, type Films } from './film_copies.ts';
import { requestOrigin } from '../core/http/origin.ts';
import { file_type, is_playlist } from './mime.ts';
import { preview_missing } from './chat_previews.ts';
import { open, readFile } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { sendFile } from '../core/http/static.ts';
import type { PageWriter, Writers } from '../agent_access/contracts.ts';
import { PageAccess } from '../agent_access/pages.ts';
import { close_file, is_text } from './closed_page/file.ts';
import { ABOUT_OLD_APP, shows_closed_pages } from './closed_page/old_app.ts';
import { send_closed_page } from './closed_page/index.ts';
import { packed_page } from './closed_page/packed.ts';
import { agent_of, copy_writers, file_writers, keep_writers } from './page_writers.ts';
import { send_sealed_page } from './sealed_page.ts';
import { file_response_etag } from '../core/http/gzip.ts';
import {
  dictionaryBody,
  integerQuery,
  scalarQueries,
  QueryIntegerError,
} from '../list_reads/http.ts';
import { body_str } from '../tickets/routes.ts';
import { page_html, page_html_part } from '../managers/page_html.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import { read_filed_file, read_filed_html_part } from '../tickets/proposal_files.ts';
import { read_stage_design } from '../worker_types/stage_designs.ts';
import { CLOSED_PAGE_ADDRESS } from '../shared/closedPages.ts';
import type { OwnerKind } from './contracts.ts';
import {
  resolveFile,
  resolveChiefFile,
  unsafeEncoded,
  safeId,
  safeRelative,
  filesRoot,
} from './logic/paths.ts';
import { ownerRoot, writeText, deleteFile } from './managed_files.ts';
import { list_folder, listed_targets } from './catalog/folder.ts';
import { linked, link_targets } from './catalog/read.ts';
import { count_documents } from './walks.ts';
import { PAGE_SIZE, PAGE_MAX_BYTES } from './catalog/config.ts';
import { ARTIFACTS_DIRECTORY } from './logic/ticket_folder.ts';
import {
  FILE_PART_BYTES,
  file_part_start,
  type FilePart,
  type MissingTicketFile,
} from './contracts.ts';
const REUSE_MEMORY_BOUND_BYTES = 2 * 1024 * 1024;
const ETAG_CACHE_LIMIT = 512;
const ETAG_CACHE_SETTLE_MS = 2_000;
const etag_cache = new Map<string, string>();
function remember_etag(key: string, etag: string): void {
  if (etag_cache.has(key)) etag_cache.delete(key);
  else if (etag_cache.size >= ETAG_CACHE_LIMIT) etag_cache.delete(etag_cache.keys().next().value!);
  etag_cache.set(key, etag);
}
async function serve(
  request: FastifyRequest,
  reply: FastifyReply,
  file: string,
  closed: boolean,
): Promise<void> {
  if (closed && !close_file(request, reply, file))
    throw new PlannerError('not_found', 'this playlist opens as text only', {});
  const { precompressed, ...type } = file_type(file);
  // Code goes out as text.
  const mime =
    closed && (is_playlist(file) || is_text(request, type.mime)) ? 'text/plain' : type.mime;
  const filename = basename(file),
    encoded = encodeURIComponent(filename).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
    );
  const place = closed && mime === 'application/pdf' ? 'attachment' : 'inline';
  reply
    .header(
      'content-disposition',
      encoded === filename
        ? `${place}; filename="${filename.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
        : `${place}; filename*=utf-8''${encoded}`,
    )
    .header('cache-control', closed ? 'no-store' : 'private, no-cache');
  const contentType = mime.startsWith('text/') ? mime + '; charset=utf-8' : mime;
  if (!request.headers.range && !/^(audio|video)\//.test(mime)) {
    let body: Buffer | null = null;
    let length = 0;
    let stat_size = 0;
    let modified = '';
    let original_etag: string | undefined;
    let cache_key: string | null = null;
    let cacheable = false;
    const handle = await open(file, 'r');
    try {
      const read_started_ms = Date.now();
      const info = await handle.stat();
      stat_size = info.size;
      modified = info.mtime.toUTCString();
      // A compressed answer has no length, and the Mac app reads this before it loads a page early.
      reply.headers(bothNames({ 'x-regular-staff-file-bytes': info.size }));
      if (info.size <= REUSE_MEMORY_BOUND_BYTES) {
        // Cache tags only once the file's last change is clearly older than this read so a same-size
        // rewrite within one filesystem timestamp tick can never serve a stale ETag.
        const settled =
          read_started_ms - Math.max(info.mtimeMs, info.ctimeMs) >= ETAG_CACHE_SETTLE_MS;
        cache_key = `${file}\0${info.dev}\0${info.ino}\0${info.size}\0${info.mtimeMs}\0${info.ctimeMs}`;
        original_etag = settled ? etag_cache.get(cache_key) : undefined;
        const named = request.headers['if-none-match'];
        let skip_read = false;
        if (original_etag !== undefined) {
          if (request.method === 'HEAD') {
            length = info.size;
            skip_read = true;
          } else if (named !== undefined) {
            reply.header('content-type', contentType);
            const candidate = file_response_etag(
              request,
              reply,
              info.size,
              original_etag,
              precompressed,
            );
            const tag = candidate.replace(/^W\//, '');
            if (
              named
                .split(',')
                .map((v) => v.trim().replace(/^W\//, ''))
                .some((v) => v === '*' || v === tag)
            ) {
              reply.header('etag', candidate);
              reply.removeHeader('content-disposition');
              reply.code(304).send();
              return;
            }
          }
        }
        if (!skip_read) {
          let bytes = Buffer.allocUnsafe(info.size + 1);
          // Read through EOF or one byte over the bound, even if the file grows.
          while (length <= REUSE_MEMORY_BOUND_BYTES) {
            if (length === bytes.length) {
              const expanded = Buffer.allocUnsafe(REUSE_MEMORY_BOUND_BYTES + 1);
              bytes.copy(expanded, 0, 0, length);
              bytes = expanded;
            }
            const read = await handle.read(bytes, length, bytes.length - length, null);
            if (!read.bytesRead) break;
            length += read.bytesRead;
          }
          if (length <= REUSE_MEMORY_BOUND_BYTES) {
            body = bytes.subarray(0, length);
            if (settled && length === info.size) {
              const after = await handle.stat();
              cacheable =
                after.dev === info.dev &&
                after.ino === info.ino &&
                after.size === info.size &&
                after.mtimeMs === info.mtimeMs &&
                after.ctimeMs === info.ctimeMs;
            }
          }
        }
      }
    } finally {
      await handle.close();
    }
    if (body !== null || (original_etag !== undefined && request.method === 'HEAD')) {
      if (original_etag === undefined || (body !== null && length !== stat_size)) {
        original_etag = '"' + createHash('sha256').update(body!).digest('hex') + '"';
        if (cacheable && cache_key !== null && body !== null)
          remember_etag(cache_key, original_etag);
      }
      reply.header('content-type', contentType);
      const etag = file_response_etag(request, reply, length, original_etag, precompressed);
      reply.header('etag', etag);
      const named = request.headers['if-none-match'];
      const tag = etag.replace(/^W\//, '');
      if (
        named
          ?.split(',')
          .map((v) => v.trim().replace(/^W\//, ''))
          .some((v) => v === '*' || v === tag)
      ) {
        reply.removeHeader('content-disposition');
        reply.code(304).send();
        return;
      }
      await reply
        .header('content-length', length)
        .header('last-modified', modified)
        .header('accept-ranges', 'bytes')
        .send(request.method === 'HEAD' ? Buffer.alloc(0) : body);
      return;
    }
  }
  await sendFile(request, reply, file, {
    mime: contentType,
    precompressed,
    conditional: true,
    rangeErrorHeaders: ['cache-control', 'content-disposition'],
  });
}
/** `path_of` finds a file beside this one that the reader can open, by its path in the same folder. */
async function send_closed_file(
  services: AreaServices,
  request: FastifyRequest,
  reply: FastifyReply,
  file: string,
  path_of: (path: string) => string,
) {
  if (file_type(file).mime !== 'text/html') return serve(request, reply, file, true);
  const address = request.url.split('?')[0]!;
  const below = address.startsWith('/files/chief/') ? 3 : 4;
  const html = request.method === 'HEAD' ? '' : await readFile(file, 'utf8');
  const page = await packed_page(address, html, (needed) =>
    path_of(needed.split('/').slice(below).map(decodeURIComponent).join('/')),
  );
  const links = page.films && film_links(services, request, page.films, page.html);
  return send_closed_page(
    request,
    reply,
    { ...page, html: show_films(page.html, links) },
    Object.values(links?.urls ?? {}),
  );
}
/**
 * One part of a file as JSON, for `staff file get`. Machine code relays an agent's reads as JSON
 * with a size limit, so a picture or a large file cannot pass in one text answer.
 */
export async function file_part(file: string, start: string): Promise<FilePart> {
  const from = part_start(start);
  const handle = await open(file, 'r');
  try {
    const revision = async () => {
      const { ino, size, mtimeNs, ctimeNs } = await handle.stat({ bigint: true });
      return { size: Number(size), version: `${ino}-${size}-${mtimeNs}-${ctimeNs}` };
    };
    const before = await revision();
    const bytes = Buffer.alloc(FILE_PART_BYTES);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
    if ((await revision()).version !== before.version)
      throw new PlannerError('retry_later', 'the file changed during the read', {});
    return { base64: bytes.toString('base64', 0, bytesRead), ...before };
  } finally {
    await handle.close();
  }
}
function part_start(start: string): number {
  if (!/^\d{1,15}$/.test(start)) throw new PlannerError('validation', 'invalid file part', {});
  return Number(start);
}
/** The same for HTML that the home keeps. */
const kept_part = (
  { bytes, size }: { bytes: Uint8Array; size: number },
  version: string,
): FilePart => ({ base64: Buffer.from(bytes).toString('base64'), size, version });
// Reuse the requested part for small pages. For a longer page, yield between bounded reads.
async function page_text(
  first: { bytes: Uint8Array; size: number },
  start: number,
  read: (offset: number) => { bytes: Uint8Array } | null,
) {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < first.size; offset += FILE_PART_BYTES) {
    if (offset !== start) await setImmediate();
    const part = offset === start ? first : read(offset);
    if (!part) throw new PlannerError('not_found', 'page not found', {});
    chunks.push(part.bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}
/** The same for a design. */
function text_part(text: string, start: string): FilePart {
  const bytes = Buffer.from(text);
  const from = part_start(start);
  return {
    base64: bytes.toString('base64', from, from + FILE_PART_BYTES),
    size: bytes.length,
    version: createHash('sha256').update(bytes).digest('hex'),
  };
}
/** An app without the frame for a closed page gets a text. */
export const part_of_page = (
  request: FastifyRequest,
  reader: Principal,
  part: FilePart,
  closed: boolean,
): FilePart =>
  closed && !shows_closed_pages(request, reader)
    ? text_part(`<p>${ABOUT_OLD_APP}</p>`, requested_part(request)!)
    : { ...part, ...(closed && { closed }) };
export const requested_part = (request: FastifyRequest) =>
  file_part_start(request.query as Record<string, string | undefined>);
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const access = new PageAccess();
  const is_closed = (writers: (sql: ReadSql) => Writers) =>
    services.database.read((sql) => access.asks_first(sql, () => writers(sql)));
  /** HTML that the home keeps for a card or a page. The files that it names are in it. */
  const send_kept_html = (
    request: FastifyRequest,
    reply: FastifyReply,
    html: string,
    closed: boolean,
    films: Films = new Map(),
  ) => {
    if (wants_offline_page(services, request)) return offline_page(request, reply, html, films);
    const links = film_links(services, request, films, html);
    const text = show_films(html, links);
    return closed
      ? send_closed_page(
          request,
          reply,
          { html: text, misses: false },
          Object.values(links?.urls ?? {}),
        )
      : send_sealed_page(reply, [text]);
  };
  const filmsFor = (holder: string, id: string) =>
    kept_films(film_folder(services.config.db_path, holder, id));
  const withFilms = (
    request: FastifyRequest,
    part: FilePart,
    closed: boolean,
    films: Films,
    read: () => Promise<string>,
  ) => {
    const checked = html_part(request, part, closed);
    return film_part(services, request, checked, films, read, closed);
  };
  const html_part = (request: FastifyRequest, part: FilePart, closed: boolean) =>
    part_of_page(request, services.identity(request).principal, part, closed);
  /** The copy of HTML that a page shows, or null for any other file. */
  const send_page_html = (
    request: FastifyRequest,
    writer: PageWriter,
    manager_id: string,
    path: string,
    reply: FastifyReply,
  ) => {
    const sha256 = filed_reference(path);
    if (sha256 === null) return null;
    const part = requested_part(request);
    const closed = () => is_closed((sql) => copy_writers(sql, writer, sha256));
    if (part === undefined) {
      const html = services.database.read((sql) => page_html(sql, manager_id, path));
      // A reply has a then, so a database read refuses it.
      return html === null
        ? null
        : send_kept_html(request, reply, html, closed(), filmsFor(manager_id, sha256));
    }
    const from = part_start(part);
    const read = (offset: number) =>
      // Short read: one Manager page by its key, at most one file part.
      services.database.read((sql) =>
        page_html_part(sql, manager_id, path, offset, FILE_PART_BYTES),
      );
    const found = read(from);
    return (
      found &&
      withFilms(
        request,
        kept_part(found, found.sha256),
        closed(),
        filmsFor(manager_id, sha256),
        () => page_text(found, from, read),
      )
    );
  };
  // The page around the HTML of a card. The card gives it the HTML.
  film_route(app, services);
  app.get(CLOSED_PAGE_ADDRESS, (request, reply) =>
    send_closed_page(request, reply, null, frame_films(services, request)),
  );
  for (const family of ['tickets', 'managers', 'sprint-items'] as const) {
    const kind: OwnerKind = family === 'tickets' ? 'ticket' : 'manager';
    const parameter = kind === 'ticket' ? 'ticket_id' : 'manager_id';
    const label = kind === 'manager' ? 'Manager' : kind;
    for (const preview of [false, true]) {
      app.route({
        method: ['GET', 'HEAD'],
        url: `/files/${preview ? 'chat-previews/' : ''}${family}/:${parameter}/*`,
        handler: async (request, reply) => {
          const params = request.params as Record<string, string>;
          const missing = () => new PlannerError('not_found', `${label} file not found`, {});
          if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!)) throw missing();
          const owner = params[parameter]!;
          const key = `${kind}/${owner}/${params['*']!}`;
          const part = requested_part(request);
          let file: string;
          const writer: PageWriter = { kind, id: owner };
          if (kind === 'manager' && !preview) {
            const answer = send_page_html(request, writer, owner, params['*']!, reply);
            if (answer) return answer;
          }
          const stored_id = kind === 'ticket' ? filed_reference(params['*']!) : null;
          /** Another agent can write this file, and a proposal can show the file of another. */
          const closed = () =>
            is_closed((sql) =>
              stored_id === null
                ? file_writers(sql, services.config.db_path, { writer, path: params['*']! })
                : copy_writers(sql, writer, stored_id),
            );
          if (stored_id !== null && part !== undefined && !preview) {
            const from = part_start(part);
            const read = (offset: number) =>
              // Short read: one filed part of this Ticket, at most FILE_PART_BYTES.
              services.database.read((sql) =>
                read_filed_html_part(sql, owner, stored_id, offset, FILE_PART_BYTES),
              );
            const html = read(from);
            // The stored ID of HTML is its SHA-256.
            if (html)
              return withFilms(
                request,
                kept_part(html, stored_id),
                closed(),
                filmsFor(owner, stored_id),
                () => page_text(html, from, read),
              );
          }
          const filed =
            stored_id === null
              ? null
              : services.database.read((sql) =>
                  read_filed_file(sql, services.config.db_path, owner, stored_id),
                );
          if (filed && 'html' in filed && !preview)
            return send_kept_html(
              request,
              reply,
              filed.html,
              closed(),
              filmsFor(owner, stored_id!),
            );
          // Admission lets a Worker read only the artifacts of its own Manager.
          const folder =
            kind === 'manager' && services.identity(request).principal.kind === 'ticket'
              ? ARTIFACTS_DIRECTORY
              : '';
          const path_of = (path: string) =>
            resolveFile(services.config.db_path, kind, owner, path, folder);
          try {
            file = filed && 'file' in filed ? filed.file : path_of(params['*']!);
          } catch {
            if (preview && services.chatPreviews) return services.chatPreviews.missing(key, reply);
            if (kind === 'ticket' && part !== undefined) {
              const ticket = services.database.read((sql) =>
                sql.get<NonNullable<MissingTicketFile['ticket']>>(
                  'SELECT title,done_at FROM tickets WHERE id=?',
                  [owner],
                ),
              );
              throw new PlannerError('not_found', 'ticket file not found', {
                ticket: ticket ?? null,
              });
            }
            throw missing();
          }
          if (!preview && part !== undefined) {
            const found = await file_part(file, part);
            return file_type(file).mime === 'text/html'
              ? filed
                ? withFilms(request, found, closed(), filmsFor(owner, stored_id!), () =>
                    readFile(file, 'utf8'),
                  )
                : html_part(request, found, closed())
              : found;
          }
          if (!preview) {
            if (file_type(file).mime === 'text/html' && wants_offline_page(services, request))
              return offline_page(
                request,
                reply,
                await readFile(file, 'utf8'),
                filed ? filmsFor(owner, stored_id!) : path_of,
              );
            if (filed && file_type(file).mime === 'text/html') {
              const films = filmsFor(owner, stored_id!);
              if (films.size)
                return send_kept_html(
                  request,
                  reply,
                  await readFile(file, 'utf8'),
                  closed(),
                  films,
                );
            }
            if (closed()) return send_closed_file(services, request, reply, file, path_of);
            if (filed && file_type(file).mime === 'text/html')
              return send_sealed_page(
                reply,
                (await open(file)).createReadStream({ encoding: 'utf8' }),
              );
            return serve(request, reply, file, false);
          }
          if (!services.chatPreviews) return preview_missing(reply);
          return services.chatPreviews.send(request, reply, key, file, file_type(file).mime);
        },
      });
    }
    if (kind === 'ticket') continue;
    for (const method of ['PUT', 'DELETE'] as const)
      app.route({
        method,
        url: `/files/${family}/:${parameter}/*`,
        handler: async (request, reply) => {
          const params = request.params as Record<string, string>,
            path = params['*']!;
          const owner = params[parameter]!;
          if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!))
            throw new PlannerError('not_found', `${label} file not found`, {});
          if (method === 'PUT' && !dictionaryBody(request.body, reply)) return;
          const content =
            method === 'PUT' ? body_str(request.body as Record<string, unknown>, 'content') : '';
          const root = ownerRoot(services.config.db_path, kind, owner, method === 'PUT');
          if (method === 'PUT') {
            const bytes = Buffer.from(content);
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            const { principal } = services.identity(request);
            services.database.write((tx) =>
              keep_writers(tx, { kind, id: owner }, sha256, bytes.length, agent_of(principal)),
            );
            writeText(root!, path, content, label);
          }
          if (method === 'DELETE') deleteFile(root, path, label);
          if (method === 'DELETE') return { ok: true, [parameter]: owner, path };
          return { [parameter]: owner, path, url: `/files/managers/${owner}/${path}` };
        },
      });
  }
  // The HTML of a design, sealed like the HTML of an agent. The card reads it in parts.
  app.get<{ Params: { sha256: string } }>(
    '/files/stage-designs/:sha256/card.html',
    async (request, reply) => {
      const html = services.database.read((sql) => read_stage_design(sql, request.params.sha256));
      if (html === null) throw new PlannerError('not_found', 'design not found', {});
      const part = requested_part(request);
      // The home does not keep who wrote a design.
      const closed = is_closed(() => [null]);
      if (part === undefined) return send_kept_html(request, reply, html, closed);
      return html_part(request, text_part(html, part), closed);
    },
  );
  // The Chief's home has no writes and no owner ID. Only identified callers read it.
  for (const preview of [false, true]) {
    app.route({
      method: ['GET', 'HEAD'],
      url: `/files/${preview ? 'chat-previews/' : ''}chief/*`,
      handler: async (request, reply) => {
        const missing = () => new PlannerError('not_found', 'The Boss file not found', {});
        if (services.identity(request).principal.kind === 'unidentified')
          throw new PlannerError('agent_forbidden', 'this request has no Regular Staff identity');
        if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!)) throw missing();
        const path = (request.params as { '*': string })['*'];
        const writer: PageWriter = { kind: 'chief', id: '' };
        const page = preview ? null : send_page_html(request, writer, CHIEF_ID, path, reply);
        if (page) return page;
        const key = `chief/${path}`;
        let file: string;
        try {
          file = resolveChiefFile(services.config.db_path, path);
        } catch {
          if (preview && services.chatPreviews) return services.chatPreviews.missing(key, reply);
          throw missing();
        }
        const part = requested_part(request);
        if (!preview && part !== undefined) {
          const found = await file_part(file, part);
          return file_type(file).mime === 'text/html'
            ? html_part(
                request,
                found,
                is_closed(() => [writer]),
              )
            : found;
        }
        if (
          !preview &&
          file_type(file).mime === 'text/html' &&
          wants_offline_page(services, request)
        )
          return offline_page(request, reply, await readFile(file, 'utf8'), (needed) =>
            resolveChiefFile(services.config.db_path, needed),
          );
        if (!preview)
          return is_closed(() => [writer])
            ? send_closed_file(services, request, reply, file, (needed) =>
                resolveChiefFile(services.config.db_path, needed),
              )
            : serve(request, reply, file, false);
        if (!services.chatPreviews) return preview_missing(reply);
        return services.chatPreviews.send(request, reply, key, file, file_type(file).mime);
      },
    });
  }
  app.get('/api/artifact-catalog/:kind/:owner_id', async (request) => {
    const { kind, owner_id: owner } = request.params as { kind: OwnerKind; owner_id: string };
    if (!['ticket', 'manager'].includes(kind))
      throw new HttpError(422, [
        {
          type: 'literal_error',
          loc: ['path', 'kind'],
          msg: "Input should be 'ticket' or 'manager'",
          input: kind,
          ctx: { expected: "'ticket' or 'manager'" },
        },
      ]);
    const query = scalarQueries(request.query as Record<string, string>),
      directory = query.directory ?? '';
    let offset: number, limit: number;
    try {
      offset = integerQuery(query.offset, 'offset') ?? 0;
      limit = integerQuery(query.limit, 'limit') ?? PAGE_SIZE;
    } catch (error) {
      if (error instanceof QueryIntegerError) throw new HttpError(422, [error.payload()]);
      throw error;
    }
    try {
      safeId(owner);
      if (directory) safeRelative(directory);
    } catch {
      throw new PlannerError('validation', 'invalid artifact directory', {});
    }
    if (offset < 0 || limit < 1 || limit > PAGE_SIZE)
      throw new PlannerError('validation', 'invalid artifact page', {});
    if (kind === 'ticket')
      services.database.read((sql) => {
        if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [owner]))
          throw new PlannerError('not_found', 'ticket not found', {});
      });
    const configured = services.config.db_path,
      db = join(realpathSync(dirname(configured)), basename(configured));
    const root = join(filesRoot(db, kind), owner),
      prefix = `/files/${kind === 'manager' ? 'managers' : kind + 's'}/${owner}/`;
    // A summary skips the unbounded root listing. Paging uses directory entries.
    const documents =
      query.count === 'files' && !directory ? await count_documents(root, kind === 'ticket') : null;
    const listing = documents ? null : await list_folder(root, prefix, directory);
    const rows = listing?.rows ?? [];
    const listed =
      !directory && kind === 'ticket'
        ? await listed_targets(
            root,
            prefix,
            services.database.read((sql) => link_targets(sql, owner)),
          )
        : new Set<string>();
    return services.database.read((sql) => {
      let total = rows.length,
        window = rows.slice(offset, offset + limit),
        revision = '0';
      if (!directory && kind === 'ticket') {
        const links = linked(
          sql,
          owner,
          requestOrigin(request),
          listed,
          Math.max(0, offset - rows.length),
          Math.max(0, limit - window.length),
          filesRoot(db, 'ticket'),
        );
        total += links.total;
        window = [...window, ...links.entries];
        revision = String(
          sql.get<{ revision: number }>(
            'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
            ['ticket-artifact-links', owner],
          )?.revision ?? 0,
        );
      }
      if (documents) return { ...documents, files: documents.files + total };
      const entries = [];
      let used = 0;
      for (const row of window) {
        const size = Buffer.byteLength(JSON.stringify(row));
        if (used + size > PAGE_MAX_BYTES) {
          if (!entries.length)
            throw new PlannerError('validation', 'artifact metadata exceeds page budget', {});
          break;
        }
        used += size;
        entries.push(row);
      }
      // The hidden links enter the revision, so a client restarts its pages when they change.
      const listed_revision = listed.size
        ? createHash('sha256')
            .update(listing!.revision + JSON.stringify([...listed].sort()))
            .digest('hex')
        : listing!.revision;
      return { revision: listed_revision + ':' + revision, directory, offset, total, entries };
    });
  });
};
