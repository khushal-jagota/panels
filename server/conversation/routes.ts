import { offline_page, wants_offline_page } from '../files/offline_page.ts';
import { account_for_start, initial_account } from '../agent_accounts/index.ts';
import { DEFAULT_BACKEND_INSTANCE_ID } from '../drivers/built_in.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
import { attachment_size } from './views/linked_media.ts';
import { read_cancellations } from './cancellations.ts';
import { owner_send_outcome } from '../message_delivery/owner_sends.ts';
import { read_machine } from '../machines/data.ts';
import { KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { sendFile } from '../core/http/static.ts';
import { preview_missing } from '../files/chat_previews.ts';
import { a_program_asks_first, PageAccess } from '../agent_access/pages.ts';
import { close_file, is_text } from '../files/closed_page/file.ts';
import { send_closed_page } from '../files/closed_page/index.ts';
import { film_links, film_part, show_films } from '../files/page_films.ts';
import { kept_films } from '../files/film_copies.ts';
import { file_part, part_of_page, requested_part } from '../files/routes.ts';
import { send_sealed_page } from '../files/sealed_page.ts';
import { page_of_file_id } from '../shared/message_pages.ts';
import { declared_client } from '../client_versions/identity.ts';
import { read_page_answers, writers_of_message_page } from './message_pages/data.ts';
import { SEALED_PAGE_QUERY } from './logic/file_address.ts';
import { body_fields, Fields, object } from './http/intake.ts';
import {
  answer_attachments,
  keep_answer_attachments,
  type SentAnswerAttachment,
} from './http/user_input.ts';
import type { ConversationHttpWriteScope } from './http/writes.ts';
import { readable_tool_call_detail } from './tool_detail.ts';
import { MessageFileMissing } from './record/message_files.ts';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { HttpError } from '../core/http/errors.ts';
import { dictionaryBody, scalarQueries } from '../list_reads/http.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import {
  ConversationAlreadyStarted,
  ConversationRoleMaterials,
  ConversationStartRequest,
} from './contracts.ts';
import type { ConversationAccess } from './contracts.ts';
import { ToolCallFinishedEventPayload, UserInputAnswer } from './events.ts';
import {
  conversation_message_content,
  delivery_fate_json,
  named_choice,
  parse_owner_send_body,
  UploadHttpError,
} from './http.ts';
import type { OwnerSendBody } from './http.ts';
import {
  names_a_choice,
  selection_change_of,
  whole_pick,
  type SelectionChange,
} from './logic/run_choice.ts';
import { read_conversation_state, read_history, read_unread_messages } from './reads.ts';
import { read_next_run_choice } from './record/data/run_choice.ts';
import { MessageContentEmpty, MessageContentNotPieces } from './message_content.ts';
import { resolve_conversation_start_request } from './logic/conversation_start_resolution.ts';
import type { SqliteProcessConversationSystem } from './system.ts';
import { type ConversationViewRuntime } from './views/routes.ts';
import { AttachmentUploadService } from './attachment_uploads/service.ts';
import { AttachmentUploadError } from './attachment_uploads/contracts.ts';
import { attachment_send_admission } from './attachment_send_admission.ts';

interface RecordedConversationHttpRuntime {
  readonly core?: SqliteProcessConversationSystem;
  readonly record: ConversationViewRuntime;
  readonly writes: ConversationHttpWriteScope;
}
export interface ConversationHttpRuntime extends RecordedConversationHttpRuntime {
  readonly core: SqliteProcessConversationSystem;
}
function start_request(raw: unknown, runtime: ConversationHttpRuntime): ConversationStartRequest {
  const fields = body_fields(raw);
  const conversation_id = fields.text('conversation_id');
  const model = fields.text('model');
  const backend_key = fields.choice('backend_key', KNOWN_BACKEND_INSTANCE_IDS, true, false);
  const account_id = fields.text('account_id', true, false);
  const reasoning_effort = fields.text('reasoning_effort', true, false);
  const role_text = fields.text('role_text', true, false);
  const identity: [string, string][] = [];
  const stated_identity = fields.body.identity_environment_variables;
  if (stated_identity != null) {
    if (!object(stated_identity))
      fields.issue(
        'dict_type',
        ['identity_environment_variables'],
        'Input should be a valid dictionary',
        stated_identity,
      );
    else
      for (const [key, value] of Object.entries(stated_identity)) {
        if (typeof value !== 'string')
          fields.issue(
            'string_type',
            ['identity_environment_variables', key],
            'Input should be a valid string',
            value,
          );
        else identity.push([key, value]);
      }
  }
  let workspace_folder = fields.text('workspace_folder', true, false);
  const access = fields.choice('access', ['full'], true, false);
  const machine_id = fields.text('machine_id', true, false);
  fields.finish();
  if (identity.length > 0)
    throw new HttpError(422, 'generic conversation starts cannot assign an agent identity');
  if (workspace_folder === '~') workspace_folder = homedir();
  else if (workspace_folder?.startsWith('~/'))
    workspace_folder = join(homedir(), workspace_folder.slice(2));
  const request = new ConversationStartRequest({
    conversation_id: conversation_id!,
    model: model!,
    backend_key: backend_key as BackendInstanceId | null,
    account_id:
      account_id ??
      runtime.record.database.read((sql) =>
        initial_account(sql, backend_key ?? DEFAULT_BACKEND_INSTANCE_ID, machine_id ?? undefined),
      ),
    reasoning_effort,
    role_materials:
      role_text === null
        ? null
        : new ConversationRoleMaterials({ role_text, identity_environment_variables: identity }),
    workspace_folder,
    access: access as ConversationAccess | null,
    machine_id,
  });
  try {
    resolve_conversation_start_request(request);
  } catch (error) {
    if (error instanceof Error) throw new HttpError(422, error.message);
    throw error;
  }
  return request;
}
function found<T>(conversation_id: string, value: T | null): T {
  if (value === null) throw new HttpError(404, `no conversation ${conversation_id}`);
  return value;
}
function require_conversation(runtime: RecordedConversationHttpRuntime, id: string) {
  return found(id, runtime.record.store.read_conversation(id));
}
function integer_queries(raw: unknown, names: readonly string[]) {
  const values = scalarQueries(object(raw) ? raw : {});
  const fields = new Fields(values, ['query']);
  const parsed: Record<string, number | null> = {};
  for (const name of names) parsed[name] = fields.integer(name, false);
  fields.finish();
  return parsed;
}
export function mutable_conversation(
  runtime: { readonly record: Pick<ConversationHttpRuntime['record'], 'database'> },
  conversation_id: string,
): void {
  const associated = runtime.record.database.read((sql) =>
    sql.get<{ conversation_id: string | null }>(
      'SELECT tickets.conversation_id FROM ticket_conversations JOIN tickets ' +
        'ON tickets.id=ticket_conversations.ticket_id WHERE ticket_conversations.conversation_id=?',
      [conversation_id],
    ),
  );
  if (associated && associated.conversation_id !== conversation_id)
    throw new HttpError(409, "the conversation is not the Ticket's active conversation");
}
export function unassociated_send(runtime: ConversationHttpRuntime, conversation_id: string): void {
  const associated = runtime.record.database.read((sql) =>
    sql.get(
      'SELECT 1 FROM ticket_conversations WHERE conversation_id=? ' +
        'UNION ALL SELECT 1 FROM agents WHERE conversation_id=? LIMIT 1',
      [conversation_id, conversation_id],
    ),
  );
  const record = runtime.record.store.read_conversation(conversation_id);
  const actor = new Map(record?.identity_environment_variables ?? []).get('PLAN_ACTOR');
  if (
    associated ||
    (actor !== undefined && ['worker', 'reviewer', 'subagent', 'chief', 'manager'].includes(actor))
  )
    throw new HttpError(409, 'employee conversations accept messages only through Send Message');
}
async function state_json(runtime: RecordedConversationHttpRuntime, conversation_id: string) {
  const { core } = runtime;
  const input = {
    conversation_id,
    is_running: (await core?.is_running(conversation_id)) ?? false,
    steering_backends: core
      ? KNOWN_BACKEND_INSTANCE_IDS.filter((key) => core.supports_active_steering(key))
      : [],
    now_ms: Date.now(),
  };
  return found(
    conversation_id,
    runtime.record.database.read((sql) => read_conversation_state(sql, input)),
  );
}
function direct_send_body(body: unknown, reply: FastifyReply) {
  const fields = body_fields(body);
  body = fields.body;
  if (!dictionaryBody(body, reply)) return null;
  // Direct SendBody carries model_change/reasoning_effort_change, unlike owner-send configuration.
  const adapted: Record<string, unknown> = {};
  for (const field of [
    'content',
    'sender_label',
    'mode',
    'sender_message_id',
    'sent_at_unix_milliseconds',
  ]) {
    if (field in body) adapted[field] = body[field];
  }
  if ('model_change' in body) adapted.model = body.model_change;
  if ('reasoning_effort_change' in body) adapted.reasoning_effort = body.reasoning_effort_change;
  return parse_owner_send_body(adapted, reply, {
    original_body: body,
    model: 'model_change',
    reasoning_effort: 'reasoning_effort_change',
  });
}
function direct_selection_change(
  database: Database,
  conversation_id: string,
  body: OwnerSendBody,
): SelectionChange | null {
  const named = named_choice(body);
  if (!names_a_choice(named)) return null;
  const running = database.read((sql) => read_next_run_choice(sql, conversation_id));
  if (running === null)
    throw new PlannerError('validation', 'this conversation has no recorded model to change');
  return selection_change_of(whole_pick(named, running, { backend_fixed: true }));
}
function send_error(error: unknown): never {
  if (
    error instanceof MessageContentEmpty ||
    error instanceof MessageContentNotPieces ||
    (error instanceof Error &&
      error.message === 'sender_message_id already names a different message')
  )
    throw new HttpError(422, error.message);
  throw error;
}
function answer_operation_id(fields: Fields): string | null {
  const value = fields.text('operation_id', false, false);
  if (value === '') {
    fields.issue(
      'string_too_short',
      ['operation_id'],
      'String should have at least 1 character',
      value,
    );
    return null;
  }
  return value;
}
/**
 * A repeat of an answer that already has a receipt gets its saved fate from any conversation, so a
 * retry still works after the Ticket moved on. Any other answer needs the active conversation.
 */
function answerable_conversation(
  runtime: ConversationHttpRuntime,
  conversation_id: string,
  operation_id: string | null,
): void {
  if (operation_id !== null && runtime.core.answer_receipt(conversation_id, operation_id) !== null)
    return;
  mutable_conversation(runtime, conversation_id);
}
async function answer_error<T>(answer: () => Promise<T>): Promise<T> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof AttachmentUploadError) throw new UploadHttpError(error);
    if (error instanceof Error && error.message === 'operation_id already names a different answer')
      throw new HttpError(422, error.message);
    throw error;
  }
}
export function createRecordedConversationRoutes(
  runtime: RecordedConversationHttpRuntime,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id',
      async (request) => state_json(runtime, request.params.conversation_id),
    );
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/unread-messages',
      (request) => {
        const { conversation_id } = request.params;
        const client = declared_client(request.headers['x-regular-staff-client']);
        return found(
          conversation_id,
          runtime.record.database.read((sql) =>
            read_unread_messages(sql, { conversation_id }, client),
          ),
        );
      },
    );
    // What the User sent from a live page, so that each device shows it. Null while nobody answered.
    app.get<{ Params: { conversation_id: string; page_id: string } }>(
      '/conversations/:conversation_id/page-answers/:page_id',
      (request) => {
        const page = page_of_file_id(request.params.page_id);
        if (page === null) throw new HttpError(404, 'no such page');
        return {
          fields: services.database.read((sql) =>
            read_page_answers(sql, request.params.conversation_id, page),
          ),
        };
      },
    );
    app.get<{ Params: { conversation_id: string; sequence: string } }>(
      '/conversations/:conversation_id/events/:sequence/detail',
      async (request) => {
        const fields = new Fields({ sequence: request.params.sequence }, ['path']);
        const sequence = fields.integer('sequence');
        fields.finish();
        const id = request.params.conversation_id;
        const record = require_conversation(runtime, id);
        const event = runtime.record.store.read_event(id, sequence!);
        if (event === null && runtime.record.store.sequence_expired(id, sequence!))
          throw new PlannerError('diagnostic_expired', 'This diagnostic detail expired.');
        if (!(event?.payload instanceof ToolCallFinishedEventPayload))
          throw new HttpError(404, `conversation ${id} has no finished tool call at ${sequence}`);
        return {
          detail: readable_tool_call_detail(event.payload.detail, {
            backend_key: record.backend_key,
          }),
        };
      },
    );
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/history',
      (request) => {
        const { conversation_id } = request.params;
        const {
          after,
          before,
          limit: asked,
          message_rows,
        } = integer_queries(request.query, ['after', 'before', 'limit', 'message_rows']);
        const limit = asked ?? DEFAULT_LIST_LIMIT;
        if (limit < 1 || limit > 100)
          throw new PlannerError('validation', 'limit must be between 1 and 100', { limit });
        if (before !== null && after !== null)
          throw new PlannerError('validation', 'a page reads one direction: after, or before', {
            after,
            before,
          });
        return found(
          conversation_id,
          runtime.record.database.read((sql) =>
            read_history(sql, {
              conversation_id,
              after,
              before,
              limit,
              message_rows: message_rows === 1,
            }),
          ),
        );
      },
    );
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/cancellations',
      (request) => {
        const { conversation_id } = request.params;
        require_conversation(runtime, conversation_id);
        const { limit, offset } = integer_queries(request.query, ['limit', 'offset']);
        if (
          (limit ?? DEFAULT_LIST_LIMIT) < 1 ||
          (limit ?? DEFAULT_LIST_LIMIT) > 100 ||
          (offset ?? 0) < 0
        )
          throw new HttpError(422, 'Use a limit from 1 to 100 and a nonnegative offset');
        return {
          cancellations: runtime.record.database.read((sql) =>
            read_cancellations(sql, conversation_id, limit ?? DEFAULT_LIST_LIMIT, offset ?? 0),
          ),
        };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/owner-read',
      async (request) => {
        const fields = body_fields(request.body);
        const through = fields.integer('through_sequence');
        const { finished_sequences = [] } = fields.body;
        if (
          !Array.isArray(finished_sequences) ||
          !finished_sequences.every((sequence) => Number.isSafeInteger(sequence))
        )
          fields.issue(
            'list_type',
            ['finished_sequences'],
            'Input should be a list of integers',
            finished_sequences,
          );
        fields.finish();
        if (through! < 0) throw new HttpError(422, 'through_sequence must be non-negative');
        const record = await runtime.writes.run(() =>
          runtime.record.store.advance_owner_read_through_sequence(
            request.params.conversation_id,
            through!,
            finished_sequences as number[],
          ),
        );
        if (record === null)
          throw new HttpError(404, `no conversation ${request.params.conversation_id}`);
        return { owner_read_through_sequence: record.owner_read_through_sequence };
      },
    );
  };
}
export function createConversationRoutes(
  runtime: ConversationHttpRuntime,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    await createRecordedConversationRoutes(runtime)(app, services);
    app.get<{
      Params: { message_id: string };
      Querystring: { owner_kind?: string; owner_id?: string };
    }>('/owner-sends/:message_id', async (request) => {
      const { owner_kind, owner_id } = request.query;
      const { message_id } = request.params;
      if (
        (owner_kind !== 'chief' && owner_kind !== 'manager' && owner_kind !== 'ticket') ||
        typeof owner_id !== 'string' ||
        owner_id.length === 0 ||
        (owner_kind === 'chief' && owner_id !== 'chief') ||
        message_id.length === 0
      )
        throw new HttpError(422, 'Invalid owner send address');
      return {
        outcome: owner_send_outcome(
          runtime.record.database,
          { kind: owner_kind, id: owner_id },
          message_id,
        ),
      };
    });
    app.post('/conversations', async (request, reply) => {
      const requested = start_request(request.body, runtime);
      const { machine_id } = requested;
      if (machine_id !== null) runtime.record.database.read((sql) => read_machine(sql, machine_id));
      const program = requested.backend_key ?? DEFAULT_BACKEND_INSTANCE_ID;
      const account = runtime.record.database.read((sql) =>
        account_for_start(sql, {
          program,
          account_id: requested.account_id,
          runs_on: machine_id ?? undefined,
        }),
      );
      if ('refusal' in account) throw new HttpError(422, account.refusal);
      const start = new ConversationStartRequest({ ...requested, ...account });
      try {
        await runtime.core.start_conversation(start);
      } catch (error) {
        if (error instanceof ConversationAlreadyStarted)
          throw new HttpError(409, `conversation ${start.conversation_id} already exists`);
        throw error;
      }
      reply.code(201);
      return state_json(runtime, start.conversation_id);
    });
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/composer-catalog',
      async (request) => ({
        composer_catalog: require_conversation(
          runtime,
          request.params.conversation_id,
        ).composer_catalog.map((entry) => ({
          kind: entry.kind,
          display_text: entry.display_text,
          insertion_text: entry.insertion_text,
          description: entry.description,
          argument_hint: entry.argument_hint,
        })),
      }),
    );
    const page_access = new PageAccess();
    for (const preview of [false, true]) {
      app.route<{ Params: { conversation_id: string; stored_file_id: string } }>({
        method: ['GET', 'HEAD'],
        url: `/conversations/:conversation_id/files/:stored_file_id${preview ? '/chat-preview' : ''}`,
        async handler(request, reply) {
          const { conversation_id, stored_file_id } = request.params;
          require_conversation(runtime, conversation_id);
          const files = runtime.core.options.message_files;
          const key = `conversation/${conversation_id}/${stored_file_id}`;
          let path;
          const page = page_of_file_id(stored_file_id);
          if (page) await runtime.record.message_pages.keep_if_missing(conversation_id, page);
          try {
            path = files.path_of(conversation_id, stored_file_id);
            await stat(path);
          } catch (error) {
            if (preview && services.chatPreviews) return services.chatPreviews.missing(key, reply);
            if (error instanceof MessageFileMissing || (error instanceof Error && 'code' in error))
              throw new HttpError(404, 'no such file');
            throw error;
          }
          let media_type =
            (await files.media_type_of(conversation_id, stored_file_id)) ??
            'application/octet-stream';
          if (preview) {
            if (!services.chatPreviews) return preview_missing(reply);
            return services.chatPreviews.send(request, reply, key, path, media_type);
          }
          if (request.method === 'HEAD' && /^(image|video)\//.test(media_type)) {
            const size = await attachment_size(services, conversation_id, stored_file_id);
            if (size) {
              reply.header('x-media-width', size.width);
              reply.header('x-media-height', size.height);
            }
          }
          const part = requested_part(request);
          // The home keeps who wrote a page in a message, and not who sent a file.
          const closed = services.database.read((sql) =>
            page
              ? page_access.asks_first(sql, () =>
                  writers_of_message_page(sql, conversation_id, page),
                )
              : a_program_asks_first(sql),
          );
          if (part !== undefined) {
            const found = await file_part(path, part);
            if (!page) return found;
            const checked = part_of_page(
              request,
              services.identity(request).principal,
              found,
              closed,
            );
            return film_part(
              services,
              request,
              checked,
              kept_films(path + '.films'),
              () => readFile(path, 'utf8'),
              closed,
            );
          }
          // A sent file has no media type of its own, so the address says that this is a page.
          if (
            SEALED_PAGE_QUERY in (request.query as object) &&
            wants_offline_page(services, request)
          )
            return offline_page(
              request,
              reply,
              await readFile(path, 'utf8'),
              page ? kept_films(path + '.films') : undefined,
            );
          if (page && SEALED_PAGE_QUERY in (request.query as object)) {
            const films = kept_films(path + '.films');
            if (films.size) {
              const source = await readFile(path, 'utf8');
              const links = film_links(services, request, films, source);
              const html = show_films(source, links);
              return closed
                ? send_closed_page(
                    request,
                    reply,
                    { html, misses: false },
                    Object.values(links?.urls ?? {}),
                  )
                : send_sealed_page(reply, [html]);
            }
          }
          if (SEALED_PAGE_QUERY in (request.query as object))
            return closed
              ? send_closed_page(request, reply, {
                  html: await readFile(path, 'utf8'),
                  misses: false,
                })
              : send_sealed_page(reply, createReadStream(path, { encoding: 'utf8' }));
          const may_load = !closed || close_file(request, reply, path, media_type);
          if (!may_load) throw new HttpError(404, 'this playlist opens as text only');
          if (closed && is_text(request, media_type)) media_type = 'text/plain';
          // The plain address is the download. The sender names the type, and HTML, XML and SVG can run
          // scripts, so none may run with the login of the User there.
          if (/html|xml/i.test(media_type) && !closed)
            reply.header('content-security-policy', 'sandbox');
          if (media_type.startsWith('text/') && !media_type.toLowerCase().includes('charset='))
            media_type += '; charset=utf-8';
          reply.header('x-content-type-options', 'nosniff');
          return sendFile(request, reply, path, {
            mime: media_type,
            // The copy of a page can still get a picture that arrives later.
            cache: closed
              ? 'no-store'
              : page
                ? 'private, no-cache'
                : 'private, max-age=31536000, immutable',
          });
        },
      });
    }
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/send',
      async (request, reply) => {
        const body = direct_send_body(request.body, reply);
        if (body === null) return;
        const id = request.params.conversation_id;
        return conversation_link_lock(`conversation:${id}`).run(async () => {
          mutable_conversation(runtime, id);
          unassociated_send(runtime, id);
          const admission = attachment_send_admission(
            services.database,
            services.config.db_path,
            body.content,
            body.sender_message_id,
            { kind: 'conversation', id, expected_conversation_id: id },
            { kind: 'owner', id: 'owner' },
            services.identity(request).principal,
          );
          try {
            await admission?.preflight(id);
            const content = admission
              ? await admission.content(id)
              : conversation_message_content(id, body.content);
            const fate = await runtime.core.send(id, content, {
              sender_label: body.sender_label,
              sender: services.identity(request).principal,
              mode: body.mode,
              selection_change: direct_selection_change(services.database, id, body),
              sender_message_id: body.sender_message_id,
              sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
            });
            admission?.finish(fate);
            return delivery_fate_json(fate);
          } catch (error) {
            admission?.abort_before_dispatch();
            send_error(error);
          }
        });
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/interrupt',
      async (request, reply) => {
        mutable_conversation(runtime, request.params.conversation_id);
        await runtime.core.interrupt(request.params.conversation_id, {
          reason: 'explicit_interrupt',
          principal: services.identity(request).principal,
        });
        return reply.code(204).send();
      },
    );
    app.delete<{
      Params: { conversation_id: string; held_prompt_id: string };
      Querystring: { for?: string; operation_id?: string };
    }>('/conversations/:conversation_id/held-prompts/:held_prompt_id', async (request) => {
      const { conversation_id, held_prompt_id } = request.params;
      mutable_conversation(runtime, conversation_id);
      return {
        discarded: await runtime.core.discard_held_prompt(
          conversation_id,
          held_prompt_id,
          request.query.for === 'edit',
          request.query.operation_id,
        ),
      };
    });
    app.post<{ Params: { conversation_id: string; held_prompt_id: string } }>(
      '/conversations/:conversation_id/held-prompts/:held_prompt_id/promote',
      async (request) => {
        const fields = body_fields(request.body);
        const mode = fields.choice('mode', ['send_now', 'steer']);
        fields.finish();
        const { conversation_id, held_prompt_id } = request.params;
        mutable_conversation(runtime, conversation_id);
        const fate = await runtime.core.promote_held_prompt(
          conversation_id,
          held_prompt_id,
          mode as 'send_now' | 'steer',
          { reason: 'held_prompt_promotion', principal: services.identity(request).principal },
        );
        return fate === null
          ? { promoted: false }
          : { promoted: true, ...delivery_fate_json(fate) };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/permission-answers',
      async (request) => {
        const { kind } = services.identity(request).principal;
        if (kind !== 'owner')
          throw new PlannerError('agent_forbidden', 'Only the User can answer this.', {
            principal_kind: kind,
          });
        const fields = body_fields(request.body);
        const ask_id = fields.text('ask_id');
        const option_id = fields.text('option_id');
        const operation_id = answer_operation_id(fields);
        fields.extras(['ask_id', 'option_id', 'operation_id']);
        fields.finish();
        answerable_conversation(runtime, request.params.conversation_id, operation_id);
        return {
          fate: await answer_error(() =>
            runtime.core.answer_permission_ask(
              request.params.conversation_id,
              ask_id!,
              option_id!,
              operation_id,
            ),
          ),
        };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/user-input-answers',
      async (request) => {
        const fields = body_fields(request.body);
        const request_id = fields.text('request_id');
        const answers: UserInputAnswer[] = [];
        const uploads = new Map<string, SentAnswerAttachment[]>();
        const supplied = fields.body.answers;
        if (!('answers' in fields.body))
          fields.issue('missing', ['answers'], 'Field required', fields.body);
        else if (!object(supplied))
          fields.issue('dict_type', ['answers'], 'Input should be a valid dictionary', supplied);
        else
          for (const [question_id, value] of Object.entries(supplied)) {
            const nested = new Fields(value, ['body', 'answers', question_id]);
            if (object(value)) {
              if (value.attachments !== undefined)
                uploads.set(question_id, answer_attachments(value.attachments, question_id));
              const choices = value.answers;
              if (!('answers' in value))
                nested.issue('missing', ['answers'], 'Field required', value);
              else if (!Array.isArray(choices))
                nested.issue('list_type', ['answers'], 'Input should be a valid list', choices);
              else {
                choices.forEach((choice, index) => {
                  if (typeof choice !== 'string')
                    nested.issue(
                      'string_type',
                      ['answers', index],
                      'Input should be a valid string',
                      choice,
                    );
                });
                if (nested.issues.length === 0)
                  answers.push(new UserInputAnswer({ question_id, answers: choices as string[] }));
              }
            }
            fields.issues.push(...nested.issues);
          }
        const operation_id = answer_operation_id(fields);
        fields.extras(['request_id', 'answers', 'operation_id']);
        fields.finish();
        answerable_conversation(runtime, request.params.conversation_id, operation_id);
        const attached = await answer_error(() =>
          keep_answer_attachments(
            request.params.conversation_id,
            request_id!,
            operation_id,
            answers,
            uploads,
            services.identity(request).principal,
            new AttachmentUploadService(services.database, services.config.db_path),
          ),
        );
        try {
          const fate = await answer_error(() =>
            runtime.core.answer_user_input(
              request.params.conversation_id,
              request_id!,
              attached.answers,
              operation_id,
              services.identity(request).principal,
            ),
          );
          attached.finish(fate === 'refused' ? 'refused' : 'accepted');
          return { fate };
        } catch (error) {
          attached.finish('uncertain');
          throw error;
        }
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/user-input-declines',
      async (request) => {
        const fields = body_fields(request.body);
        const request_id = fields.text('request_id');
        const operation_id = answer_operation_id(fields);
        fields.extras(['request_id', 'operation_id']);
        fields.finish();
        answerable_conversation(runtime, request.params.conversation_id, operation_id);
        return {
          fate: await answer_error(() =>
            runtime.core.decline_user_input(
              request.params.conversation_id,
              request_id!,
              operation_id,
            ),
          ),
        };
      },
    );
    app.get<{ Params: { conversation_id: string; operation_id: string } }>(
      '/conversations/:conversation_id/answer-receipts/:operation_id',
      async (request) => {
        require_conversation(runtime, request.params.conversation_id);
        const fate = runtime.core.answer_receipt(
          request.params.conversation_id,
          request.params.operation_id,
        );
        return {
          receipt: fate === null ? null : { operation_id: request.params.operation_id, fate },
        };
      },
    );
  };
}
