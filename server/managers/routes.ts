import { instruction_files } from '../agent_homes/agent_home.ts';
import { write_with_chat_rows } from '../conversation/courtesy_rows.ts';
import { ManagerCreatedEventPayload } from '../conversation/events.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { with_saved_account } from '../agent_accounts/choice.ts';
import { runs_on_first_account } from '../agent_accounts/index.ts';
import { CHIEF_ID } from './supervisors.ts';
import { discover_model } from '../conversation/backend_state.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { home_machine_id } from '../machines/home.ts';
import { JsonNumber, parse_numeric_json } from '../core/http/numeric_json.ts';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { TestClock } from '../core/clock.ts';
import { PlannerError } from '../core/contracts.ts';
import { check_edited_from } from '../core/stale_save.ts';
import {
  dictionaryBody,
  integerQuery,
  QueryIntegerError,
  scalarQueries,
} from '../list_reads/http.ts';
import { parseReadDetail, rejectParameters, requireFullForOne } from '../list_reads/logic/index.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
import { body_str, body_opt_str } from '../tickets/routes.ts';
import { resolveProject } from '../projects/data/index.ts';
import * as data from './data.ts';
import * as views from './views.ts';
import { order_manager } from './order.ts';
import { read_avatars, read_manager_avatar } from './avatars.ts';
import { renew_draft_for_look } from '../packages/data.ts';
import { parse_avatar_choice, parse_colour } from './logic/avatar_choice.ts';
import {
  parse_launch_configuration,
  launch_configuration_json,
  validate_launch_configuration,
} from './launch_settings.ts';
import { read_answer } from '../database_readers/index.ts';
import {
  archive_manager,
  deliver_after_restore,
  manager_lifecycle_lock,
  delete_manager,
  run_manager_retirement,
} from './service.ts';
import {
  CHIEF_HOLDER,
  type ManagerDeletionPreview,
  type ManagerTicketFate,
  type TicketHolder,
} from './contracts.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import { add_work_attention } from '../work_attention.ts';
import { list_artifact_entries } from '../files/manager_files.ts';
import { current_manager_id } from './id_replacements.ts';
import { declared_client } from '../client_versions/identity.ts';
import { readable_managers } from '../ios_compatibility/manager_projects.ts';
import {
  html_blocks_as_links,
  links_as_html_blocks,
} from '../ios_compatibility/page_html_blocks.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { check_page_actions } from '../action_buttons/check.ts';
import { keep_page_html } from './page_html.ts';
import {
  read_review_final_page,
  review_page_readings_snapshot,
  unsaved_chart_readings,
  write_review_final_page,
} from './review_final_page.ts';
import {
  named_choice,
  parse_owner_send_body,
  conversation_message_content,
  delivery_fate_json,
} from '../conversation/http.ts';
import { attachment_send_admission } from '../conversation/attachment_send_admission.ts';
import { send_message } from '../message_delivery/service.ts';
import { run_owner_send } from '../message_delivery/owner_sends.ts';
import { read_page, write_page, page_readings_snapshot } from './pages.ts';
import { calendar_now } from '../pages/calendar.ts';
import { stringify_numeric_response } from '../core/http/numeric_intake.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
function conversations(services: AreaServices): ConversationSystem {
  if (!services.conversationSystem) throw new Error('conversation system is unavailable');
  return services.conversationSystem;
}
function ticket_holder(value: unknown): TicketHolder {
  if (typeof value !== 'string' || !value.trim())
    throw new PlannerError('validation', 'tickets_to must be chief or a Manager id');
  return value === 'chief' ? CHIEF_HOLDER : { kind: 'manager', id: value };
}
function ticket_fate(query: {
  tickets_to?: string;
  delete_tickets?: string;
  confirmation?: string;
}): ManagerTicketFate | null {
  if (query.delete_tickets !== undefined && query.delete_tickets !== 'true')
    throw new PlannerError('validation', 'delete_tickets accepts only true');
  if (query.delete_tickets !== undefined && query.tickets_to !== undefined)
    throw new PlannerError('validation', 'use only one of tickets_to or delete_tickets');
  if (query.delete_tickets !== undefined)
    return { kind: 'delete', confirmation: query.confirmation };
  if (query.confirmation !== undefined)
    throw new PlannerError('validation', 'confirmation is only for delete_tickets');
  return query.tickets_to === undefined
    ? null
    : { kind: 'move', to: ticket_holder(query.tickets_to) };
}
const FIRST_MESSAGE = `You are new here. What the User wants is in your ${instruction_files()}, under "What this Manager is for". Start now.`;
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.addHook('preSerialization', async (request, _reply, payload) =>
    readable_managers(declared_client(request.headers['x-panels-client']), payload),
  );
  const { database, clock } = services;
  app.get('/managers/launch-defaults', async (request) => {
    return database.read((sql) => launch_configuration_json(data.read_launch_defaults(sql)));
  });
  app.put('/managers/launch-defaults', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const { edited_from, ...raw } = request.body;
    const parse = (sql: ReadSql) =>
      parse_launch_configuration(sql, raw, data.read_launch_defaults(sql), home_machine_id(sql));
    const read = database.read(parse);
    await discover_model(
      database,
      database.read(home_machine_id),
      read.employee_backend,
      read.employee_launch_model,
      read.employee_account_id,
    );
    return database.write((tx) => {
      const configuration = parse(tx);
      const saved = data.read_launch_defaults(tx);
      check_edited_from(
        with_saved_account(edited_from, saved),
        saved,
        configuration,
        'model choice',
      );
      return launch_configuration_json(data.update_launch_defaults(tx, configuration));
    });
  });
  app.get<{ Params: { item_id: string } }>('/managers/:item_id/launch-defaults', async (request) =>
    database.read((sql) =>
      launch_configuration_json(
        data.read_supervisor(sql, request.params.item_id).manager_launch_configuration,
      ),
    ),
  );
  app.put<{ Params: { item_id: string } }>(
    '/managers/:item_id/launch-defaults',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const raw = request.body;
      const machine_of = (sql: ReadSql) =>
        agent_machine_id(sql, {
          kind: 'manager',
          id: data.read_manager(sql, request.params.item_id).item.id,
        });
      const parse = (sql: ReadSql) =>
        parse_launch_configuration(
          sql,
          raw,
          data.read_manager(sql, request.params.item_id).item.manager_launch_configuration,
          machine_of(sql),
        );
      const read = database.read(parse);
      const machine = database.read(machine_of);
      await discover_model(
        database,
        machine,
        read.employee_backend,
        read.employee_launch_model,
        read.employee_account_id,
      );
      return manager_lifecycle_lock(request.params.item_id).run(async () =>
        database.write((tx) => {
          const item = data.read_manager(tx, request.params.item_id).item;
          const configuration = parse(tx);
          validate_launch_configuration(tx, configuration, item.id);
          const current = tx.get<{ conversation_id: string | null }>(
            'SELECT conversation_id FROM agents WHERE agent_key=?',
            [item.manager_agent_key],
          )?.conversation_id;
          if (
            current != null &&
            configuration.employee_backend !== item.manager_launch_configuration.employee_backend
          )
            throw new PlannerError(
              'validation',
              'An existing Manager conversation cannot change backend. Start a new conversation before you choose another backend.',
            );
          return launch_configuration_json(
            data.update_manager_launch_configuration(tx, item.id, configuration, {
              principal: services.identity(request).principal,
              clock,
              explicit_choice: true,
            }).manager_launch_configuration,
          );
        }),
      );
    },
  );
  app.post('/managers', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const body = request.body;
    if ('sprint_id' in body) throw new PlannerError('validation', 'Sprint placement is removed');
    const title = body_str(body, 'title');
    const project = body_opt_str(body, 'project');
    const project_id = body_opt_str(body, 'project_id');
    const frame = body_str(body, 'frame');
    const backend = body_opt_str(body, 'employee_backend');
    const model = body_opt_str(body, 'employee_launch_model');
    const effort = body_opt_str(body, 'employee_launch_reasoning_effort');
    const account_id = body_opt_str(body, 'employee_account_id');
    if ((backend === null) !== (model === null))
      throw new PlannerError(
        'validation',
        'a launch configuration needs both a backend and a model',
      );
    if (backend === null && (effort !== null || account_id !== null))
      throw new PlannerError(
        'validation',
        'a reasoning effort or an account needs a backend and a model',
      );
    const configuration =
      backend === null
        ? null
        : database.read((sql) =>
            parse_launch_configuration(
              sql,
              {
                employee_backend: backend,
                employee_launch_model: model,
                employee_launch_reasoning_effort: effort,
                employee_account_id: account_id,
              },
              null,
              home_machine_id(sql),
            ),
          );
    if (configuration)
      await discover_model(
        database,
        database.read(home_machine_id),
        configuration.employee_backend,
        configuration.employee_launch_model,
        configuration.employee_account_id,
      );
    const create = (tx: TransactionSql) => {
      if (configuration !== null) validate_launch_configuration(tx, configuration);
      const resolved = resolveProject(tx, project_id, project);
      const created = data.create_manager(tx, {
        title,
        frame,
        project_id: resolved?.id ?? null,
        clock,
      });
      return configuration === null
        ? created
        : data.update_manager_launch_configuration(tx, created.id, configuration, {
            principal: services.identity(request).principal,
            clock,
            explicit_choice: true,
          });
    };
    const item = await write_with_chat_rows(
      services.conversationSystem,
      services.identity(request).conversationId,
      (tx) => {
        const manager = create(tx);
        return {
          value: manager,
          payloads: [
            new ManagerCreatedEventPayload({ manager_id: manager.id, title: manager.title }),
          ],
        };
      },
      () => database.write(create),
    );
    let startup: Record<string, unknown> | null = null;
    if (frame.trim()) {
      try {
        const delivered = await send_message(
          conversations(services),
          database,
          clock,
          services.identity(request),
          { kind: 'manager', id: item.id },
          FIRST_MESSAGE,
          'queue',
          {
            sender_message_id: randomUUID(),
            retain_created_conversation: true,
            system_message: true,
          },
        );
        startup = {
          conversation_id: delivered.conversation_id,
          ...delivery_fate_json(delivered.fate),
        };
      } catch (error) {
        console.error('Saved manager but its first message failed to start', item.id, error);
        startup = {
          conversation_id: conversation_start.read_agent_conversation(
            database,
            item.manager_agent_key,
          ),
          fate: 'failed',
          error:
            'The manager was saved, but startup did not complete. Inspect its conversation before you retry.',
        };
      }
    }
    return { ...database.read((sql) => views.manager_detail(sql, item.id)), startup };
  });
  app.get('/avatars', async () => database.read(read_avatars));
  app.patch<{ Params: { item_id: string } }>('/managers/:item_id/order', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const body = request.body;
    if (Object.keys(body).some((key) => !['before', 'after'].includes(key)))
      throw new PlannerError('validation', 'Only before or after is accepted');
    const placement = {
      ...(Object.hasOwn(body, 'before') ? { before: body_str(body, 'before') } : {}),
      ...(Object.hasOwn(body, 'after') ? { after: body_str(body, 'after') } : {}),
    };
    return database.write((tx) =>
      order_manager(tx, request.params.item_id, placement, services.identity(request)),
    );
  });
  app.get('/managers', async (request, reply) => {
    const query = new URL(request.url, 'http://panels.invalid').searchParams;
    const get = (key: string) => query.getAll(key).at(-1);
    let limit: number | undefined, offset: number | undefined;
    try {
      limit = integerQuery(get('limit'), 'limit');
      offset = integerQuery(get('offset'), 'offset');
    } catch (error) {
      if (error instanceof QueryIntegerError)
        return reply.code(422).send({ detail: [error.payload()] });
      throw error;
    }
    const flags: Record<'settled' | 'archived', boolean | null> = { settled: null, archived: null };
    for (const name of ['settled', 'archived'] as const) {
      const raw = get(name);
      if (raw === undefined) continue;
      if (['true', 't', 'yes', 'y', 'on', '1'].includes(raw.toLowerCase())) flags[name] = true;
      else if (['false', 'f', 'no', 'n', 'off', '0'].includes(raw.toLowerCase()))
        flags[name] = false;
      else
        return reply.code(422).send({
          detail: [
            {
              type: 'bool_parsing',
              loc: ['query', name],
              msg: 'Input should be a valid boolean, unable to interpret input',
              input: raw,
            },
          ],
        });
    }
    const { settled, archived } = flags;
    if (archived && settled !== null)
      throw new PlannerError('validation', 'use only one of settled or archived');
    const level = parseReadDetail(get('detail'));
    const id = get('id');
    const search = get('search');
    const project = get('project');
    const project_id = get('project_id');
    const result = database.read((sql) => {
      if (id !== undefined) {
        requireFullForOne(level);
        rejectParameters('id', { search, settled, archived, project, project_id, limit, offset });
        const row = views.manager_detail(sql, current_manager_id(sql, id));
        return { response: row, rows: [row] };
      }
      const resolved = resolveProject(sql, project_id ?? null, project ?? null)?.id ?? null;
      if (level === 'full') {
        rejectParameters('detail=full', { search, settled, limit, offset });
        const rows = views.list_managers(sql, resolved, archived ?? false);
        return { response: { managers: rows }, rows };
      }
      const response = views.list_manager_summaries(
        sql,
        { limit: limit ?? DEFAULT_LIST_LIMIT, offset: offset ?? 0 },
        {
          project_id: resolved,
          search: search ?? null,
          settled,
          archived: archived ?? false,
        },
      );
      return { response, rows: response.managers };
    });
    await add_work_attention(database, [], result.rows);
    return result.response;
  });
  app.get<{ Params: { item_id: string } }>(
    '/managers/:item_id/workspace-content',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return database.read((sql) => views.manager_workspace_document(sql, request.params.item_id));
    },
  );
  app.get<{ Params: { item_id: string } }>(
    '/managers/:item_id/workspace',
    async (request, reply) => {
      const id = request.params.item_id;
      const gone = new AbortController();
      reply.raw.once('close', () => gone.abort());
      const body = await read_answer(
        services.config.read_threads_versions ? services : { database },
        'manager_workspace',
        id,
        'long',
        gone.signal,
      );
      // Only list files after the database confirms that this Manager exists.
      return {
        ...JSON.parse(body.toString()),
        artifacts: await list_artifact_entries(services.config.db_path, id),
      };
    },
  );
  app.get<{ Params: { item_id: string } }>(
    '/managers/:item_id/conversation/start-values',
    async (request) => {
      const item = database.read((sql) => data.read_manager(sql, request.params.item_id).item);
      const values = conversation_start.manager_resolve(database, item);
      return {
        backend_key: values.backend_key,
        model: values.model,
        reasoning_effort: values.reasoning_effort,
        account_id: values.account_id,
        runs_on_first_account: database.read((sql) =>
          runs_on_first_account(sql, values.machine_id),
        ),
      };
    },
  );
  app.post<{ Params: { item_id: string } }>(
    '/managers/:item_id/conversation/send',
    async (request, reply) => {
      const parsed = parse_owner_send_body(request.body, reply);
      if (parsed === null) return;
      const identity = services.identity(request);
      const target = { kind: 'manager' as const, id: request.params.item_id };
      const system = conversations(services);
      return run_owner_send(
        database,
        system,
        identity.principal,
        target,
        parsed,
        async (body, recording_receipt) => {
          const item = database.read((sql) => data.read_manager(sql, request.params.item_id).item);
          const admission = attachment_send_admission(
            database,
            services.config.db_path,
            body.content,
            body.sender_message_id,
            { kind: 'manager', id: item.id, expected_conversation_id: body.conversation_id },
            target,
            identity.principal,
          );
          const delivered = await send_message(
            system,
            database,
            clock,
            identity,
            target,
            admission !== null
              ? (id) => admission.content(id)
              : async (id) => conversation_message_content(id, body.content),
            body.mode,
            {
              admission,
              conversation_id: body.conversation_id,
              created_conversation_id: conversation_start.new_conversation_id(),
              named_choice: named_choice(body),
              owner_read_through_sequence: body.owner_read_through_sequence,
              sender_message_id: body.sender_message_id,
              sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
              reconciles_sequence: body.reconciles_sequence,
              recording_receipt,
            },
          );
          return {
            conversation_id: delivered.conversation_id,
            ...delivery_fate_json(delivered.fate),
          };
        },
        declared_client(request.headers['x-panels-client']),
      );
    },
  );
  app.post<{ Params: { item_id: string } }>(
    '/managers/:item_id/conversation/reset',
    async (request) =>
      manager_lifecycle_lock(request.params.item_id).run(async () => {
        const item = database.read((sql) => data.read_manager(sql, request.params.item_id).item);
        if (item.archived_at !== null) throw data.manager_is_archived(item);
        const conversation_id = await conversation_start.reset_agent_conversation(
          conversations(services),
          database,
          item.manager_agent_key,
          services.identity(request).principal,
        );
        return { conversation_id };
      }),
  );
  app.post<{ Params: { item_id: string } }>(
    '/managers/:item_id/archive',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      // An older iPhone app still names who takes the Tickets. They stay with the Manager.
      const { tickets_to: _ignored, ...rest } = request.body;
      if (Object.keys(rest).length)
        throw new PlannerError('validation', 'An archive takes no options');
      const manager = await archive_manager(
        conversations(services),
        database,
        request.params.item_id,
        {
          principal: services.identity(request).principal,
          now: () => clock.nowUnix(),
        },
      );
      return database.read((sql) => views.manager_detail(sql, manager.id));
    },
  );
  app.post<{ Params: { item_id: string } }>('/managers/:item_id/restore', async (request) =>
    run_manager_retirement(request.params.item_id, () =>
      manager_lifecycle_lock(request.params.item_id).run(async () => {
        const detail = database.write((tx) => {
          const { id } = data.restore_manager(tx, request.params.item_id, {
            principal: services.identity(request).principal,
            now: clock.nowUnix(),
          });
          return views.manager_detail(tx, id);
        });
        deliver_after_restore(conversations(services), database, request.params.item_id);
        return detail;
      }),
    ),
  );
  app.get<{ Params: { item_id: string } }>(
    '/managers/:item_id/deletion',
    async (request, reply): Promise<ManagerDeletionPreview> => {
      reply.header('Cache-Control', 'no-store');
      const id = request.params.item_id;
      return run_manager_retirement(id, async () =>
        database.read((sql) => data.preview_manager_deletion(sql, id)),
      );
    },
  );
  app.delete<{
    Params: { item_id: string };
    Querystring: { tickets_to?: string; delete_tickets?: string; confirmation?: string };
  }>('/managers/:item_id', async (request) => ({
    ok: true,
    ...(await delete_manager(
      conversations(services),
      database,
      request.params.item_id,
      services.config.db_path,
      {
        principal: services.identity(request).principal,
        now: () => clock.nowUnix(),
        tickets: ticket_fate(scalarQueries(request.query)),
      },
    )),
  }));
  app.patch<{ Params: { item_id: string } }>('/managers/:item_id', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const body = request.body;
    for (const key of Object.keys(body))
      if (
        ![
          'title',
          'recap',
          'project_id',
          'project',
          'avatar',
          'colour',
          'black_and_white',
        ].includes(key)
      )
        throw new PlannerError('validation', 'unknown item field', { field: key });
    if (!Object.keys(body).length)
      throw new PlannerError('validation', 'no item fields to update', {});
    const edits: Record<string, string | null> = {};
    for (const key of ['title', 'recap']) if (key in body) edits[key] = body_str(body, key);
    const colour = 'colour' in body ? parse_colour(body.colour) : undefined;
    const avatar = 'avatar' in body ? parse_avatar_choice(body.avatar) : undefined;
    const black_and_white = body.black_and_white;
    if (black_and_white !== undefined && typeof black_and_white !== 'boolean')
      throw new PlannerError('validation', 'black_and_white must be a boolean');
    return database.write((tx) => {
      if ('project' in body || 'project_id' in body)
        edits.project_id =
          resolveProject(tx, body_opt_str(body, 'project_id'), body_opt_str(body, 'project'))?.id ??
          null;
      const { item_id } = request.params;
      const look = () => JSON.stringify(read_manager_avatar(tx, item_id));
      const look_before = avatar === undefined && colour === undefined ? null : look();
      data.update_manager(tx, item_id, { edits, clock, avatar, colour, black_and_white });
      if (look_before !== null && look() !== look_before) renew_draft_for_look(tx, item_id);
      return views.manager_detail(tx, request.params.item_id);
    });
  });
  app.patch<{ Params: { item_id: string } }>(
    '/managers/:item_id/settled',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      if (
        Object.keys(request.body).join(',') !== 'settled' ||
        typeof request.body.settled !== 'boolean'
      )
        throw new PlannerError('validation', 'settled must be a boolean');
      const settled = request.body.settled;
      return database.write((tx) => {
        data.set_manager_settled(tx, request.params.item_id, {
          settled,
          principal: services.identity(request).principal,
          clock,
        });
        return views.manager_detail(tx, request.params.item_id);
      });
    },
  );
  await app.register(async (pageApp) => {
    pageApp.setReplySerializer((payload, statusCode) =>
      stringify_numeric_response(payload, statusCode >= 200 && statusCode < 300),
    );
    pageApp.removeAllContentTypeParsers();
    const pageParser = (
      _request: FastifyRequest,
      body: string | Buffer,
      done: (error: Error | null, value?: unknown) => void,
    ): void => {
      try {
        done(null, body.length ? parse_numeric_json(String(body)) : undefined);
      } catch (error) {
        done(
          Object.assign(error as Error, {
            code: 'FST_ERR_CTP_INVALID_JSON_BODY',
            jsonSource: String(body),
          }),
        );
      }
    };
    pageApp.addContentTypeParser(
      /^application\/(?:[^;]+\+)?json(?:;.*)?$/,
      { parseAs: 'string' },
      pageParser,
    );
    pageApp.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
      if (!request.headers['content-type']) pageParser(request, body, done);
      else done(null, body);
    });
    pageApp.get('/managers/chief/review-page', async () => database.read(read_review_final_page));
    pageApp.patch('/managers/chief/review-page', async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const body = request.body;
      return database.write((tx) =>
        write_review_final_page(
          tx,
          () => new AttachmentUploadService(database, services.config.db_path),
          body,
          clock.nowUnix(),
        ),
      );
    });
    pageApp.get<{ Querystring: { part?: string; ranges?: string; chart_ranges?: string } }>(
      '/managers/chief/review-page/readings',
      async (request) =>
        database.read((sql) =>
          review_page_readings_snapshot(
            sql,
            calendar_now(clock),
            clock instanceof TestClock ? clock.isoformat() : undefined,
            request.server.server,
            scalarQueries(request.query),
          ).read(),
        ),
    );
    // It saves nothing. The preview draws a page with it before a save.
    pageApp.post('/managers/chief/review-page/readings', async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const body = request.body;
      return database.read((sql) =>
        unsaved_chart_readings(
          sql,
          body,
          calendar_now(clock),
          clock instanceof TestClock ? clock.isoformat() : undefined,
        ),
      );
    });
    for (const path of ['/managers/:item_id/page', '/managers/chief/page']) {
      pageApp.get<{ Params: { item_id?: string } }>(path, async (request) =>
        html_blocks_as_links(
          declared_client(request.headers['x-panels-client']),
          database.read((sql) => read_page(sql, request.params.item_id ?? CHIEF_ID)),
        ),
      );
      pageApp.patch<{ Params: { item_id?: string } }>(path, async (request, reply) => {
        if (request.body instanceof JsonNumber) {
          return reply.code(422).send({
            detail: [
              {
                type: 'dict_type',
                loc: ['body'],
                msg: 'Input should be a valid dictionary',
                input: request.body,
              },
            ],
          });
        }
        if (!dictionaryBody(request.body, reply)) return;
        const client = declared_client(request.headers['x-panels-client']);
        const manager_id = request.params.item_id ?? CHIEF_ID;
        const { files, ...body } = request.body as Record<string, unknown>;
        const uploads = () => new AttachmentUploadService(database, services.config.db_path);
        return html_blocks_as_links(
          client,
          database.write((tx) => {
            const before = read_page(tx, manager_id).page;
            if (client?.kind === 'ios') body.page = links_as_html_blocks(client, body.page, before);
            const saved = write_page(tx, manager_id, body, (page) =>
              keep_page_html(tx, uploads, manager_id, page, files),
            );
            check_page_actions(
              tx,
              request.params.item_id === undefined
                ? { kind: 'chief', id: CHIEF_ID }
                : { kind: 'manager', id: manager_id },
              before,
              saved.page,
              clock.nowUnix(),
            );
            return saved;
          }),
        );
      });
      pageApp.get<{
        Params: { item_id?: string };
        Querystring: { part?: string; ranges?: string; chart_ranges?: string };
      }>(path + '/readings', async (request) =>
        database.read((sql) =>
          page_readings_snapshot(
            sql,
            request.params.item_id ?? CHIEF_ID,
            calendar_now(clock),
            clock instanceof TestClock ? clock.isoformat() : undefined,
            request.server.server,
            scalarQueries(request.query),
          ).read(),
        ),
      );
    }
  });
};
