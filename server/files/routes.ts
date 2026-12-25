import { requestOrigin } from '../core/http/origin.ts';
import { file_type } from './mime.ts';
import { preview_missing } from './chat_previews.ts';
import { open } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { sendFile } from '../core/http/static.ts';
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
  FILE_PART_QUERY,
  type FilePart,
  type MissingTicketFile,
} from './contracts.ts';
const REUSE_MEMORY_BOUND_BYTES = 2 * 1024 * 1024;
async function serve(request: FastifyRequest, reply: FastifyReply, file: string): Promise<void> {
  const { mime, precompressed } = file_type(file);
  const filename = basename(file),
    encoded = encodeURIComponent(filename).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
    );
  reply
    .header(
      'content-disposition',
      encoded === filename
        ? `inline; filename="${filename.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
        : `inline; filename*=utf-8''${encoded}`,
    )
    .header('cache-control', 'private, no-cache');
  const contentType = mime.startsWith('text/') ? mime + '; charset=utf-8' : mime;
  if (!request.headers.range && !/^(audio|video)\//.test(mime)) {
    const bytes = Buffer.alloc(REUSE_MEMORY_BOUND_BYTES + 1);
    let length = 0;
    let modified: string;
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      modified = info.mtime.toUTCString();
      // A compressed answer has no length, and the Mac app reads this before it loads a page early.
      reply.header('x-panels-file-bytes', info.size);
      // Read through EOF or one byte over the bound, even if the file grows.
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, null);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
    } finally {
      await handle.close();
    }
    if (length <= REUSE_MEMORY_BOUND_BYTES) {
      const body = bytes.subarray(0, length);
      const original_etag = '"' + createHash('sha256').update(body).digest('hex') + '"';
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
/**
 * One part of a file as JSON, for `panels file get`. Machine code relays an agent's reads as JSON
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
export const requested_part = (request: FastifyRequest) =>
  (request.query as Record<string, string | undefined>)[FILE_PART_QUERY];
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  /** The copy of HTML that a page shows, or null for any other file. */
  const send_page_html = (
    manager_id: string,
    path: string,
    part: string | undefined,
    reply: FastifyReply,
  ) => {
    if (part === undefined) {
      const html = services.database.read((sql) => page_html(sql, manager_id, path));
      // A reply has a then, so a database read refuses it.
      return html === null ? null : send_sealed_page(reply, [html]);
    }
    return services.database.read((sql) => {
      if (filed_reference(path) === null) return null;
      const found = page_html_part(sql, manager_id, path, part_start(part), FILE_PART_BYTES);
      return (
        found &&
        ({
          base64: Buffer.from(found.bytes).toString('base64'),
          size: found.size,
          version: found.sha256,
        } satisfies FilePart)
      );
    });
  };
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
          if (kind === 'manager' && !preview) {
            const answer = send_page_html(owner, params['*']!, part, reply);
            if (answer) return answer;
          }
          const stored_id = kind === 'ticket' ? filed_reference(params['*']!) : null;
          if (stored_id !== null && part !== undefined && !preview) {
            const from = part_start(part);
            const html = services.database.read((sql) =>
              read_filed_html_part(sql, owner, stored_id, from, FILE_PART_BYTES),
            );
            // The stored ID of HTML is its SHA-256.
            if (html)
              return {
                base64: Buffer.from(html.bytes).toString('base64'),
                size: html.size,
                version: stored_id,
              } satisfies FilePart;
          }
          const filed =
            stored_id === null
              ? null
              : services.database.read((sql) =>
                  read_filed_file(sql, services.config.db_path, owner, stored_id),
                );
          if (filed && 'html' in filed && !preview) return send_sealed_page(reply, [filed.html]);
          try {
            if (filed && 'file' in filed) file = filed.file;
            // Admission lets a Worker read only the artifacts of its own Manager.
            else
              file = resolveFile(
                services.config.db_path,
                kind,
                owner,
                params['*']!,
                kind === 'manager' && services.identity(request).principal.kind === 'ticket'
                  ? ARTIFACTS_DIRECTORY
                  : '',
              );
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
          if (!preview && part !== undefined) return file_part(file, part);
          if (!preview && filed && file_type(file).mime === 'text/html')
            return send_sealed_page(
              reply,
              (await open(file)).createReadStream({ encoding: 'utf8' }),
            );
          if (!preview) return serve(request, reply, file);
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
          if (method === 'PUT') writeText(root!, path, content, label);
          else deleteFile(root, path, label);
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
      return part === undefined ? send_sealed_page(reply, [html]) : text_part(html, part);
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
        const page = preview
          ? null
          : send_page_html(CHIEF_ID, path, requested_part(request), reply);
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
        if (!preview && part !== undefined) return file_part(file, part);
        if (!preview) return serve(request, reply, file);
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
