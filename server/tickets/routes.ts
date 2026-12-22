import { defaultSupervisor } from '../core/authority/logic.ts';
import { supervisor } from '../core/authority/service.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { apply } from './core/apply.ts';
import { TICKET_CREATE_KEYS, TICKET_EDIT_KEYS } from './logic/body_keys.ts';
import { is_record as record } from '../core/records.ts';
import type { AreaServices } from '../core/authority/register.ts';
import { requestContext } from '../core/authority/identity.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { dictionaryBody, integerQuery, QueryIntegerError } from '../list_reads/http.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
import {
  checkPage,
  parseReadDetail,
  rejectParameters,
  requireFullForOne,
} from '../list_reads/logic/index.ts';
import { resolveProject } from '../projects/data/index.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { parse_stage_review_questions } from './logic/review_questions.ts';
import { keep_stage_designs } from '../worker_types/stage_designs.ts';
import { custom_workflow_from_dict } from '../worker_types/store.ts';
import * as data from './data/index.ts';
import { discover_model } from '../conversation/backend_state.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { resolve_destination } from '../machines/data.ts';
import { TICKET_LIST_SCOPES, TICKET_NEEDS, TITLE_MAX_CHARS } from './contracts.ts';
import type { TicketEdit, TicketListFilters, TicketListScope, TicketNeed } from './contracts.ts';
import type { WorkflowDefinition, TicketWorkflowDefinition } from '../worker_types/contracts.ts';
import {
  ticket_json,
  ticket_creation_json,
  ticket_detail,
  list_tickets,
  list_ticket_summaries,
  list_ticket_summaries_by_flags,
  page_ticket_summaries,
  copy_text,
} from './views.ts';
import type { Json, TicketSummaryMatch } from './views.ts';
import { TicketCreatedEventPayload } from '../conversation/events.ts';
import { proposal_filed_event } from './logic/proposal_events.ts';
import { read_review_queue, review_body } from '../navigation/views/review_cards.ts';
import { workspace_ticket, workspace_field } from './workspace/views.ts';
import { write_with_chat_rows } from '../conversation/courtesy_rows.ts';
import { decision_routes } from './decision_routes.ts';
import { sent_files } from './proposal_files.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { add_work_attention } from '../work_attention.ts';

export function body_str(body: Json, key: string, fallback = ''): string {
  const raw = key in body ? body[key] : fallback;
  if (typeof raw !== 'string')
    throw new PlannerError('validation', `invalid ${key}`, { [key]: raw });
  return raw;
}
export function body_opt_str(body: Json, key: string): string | null {
  const raw = body[key] ?? null;
  if (raw === null) return null;
  if (typeof raw !== 'string')
    throw new PlannerError('validation', `invalid ${key}`, { [key]: raw });
  return raw;
}
function body_str_list(body: Json, key: string): string[] {
  const raw = key in body ? body[key] : [];
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string'))
    throw new PlannerError('validation', `invalid ${key}`, { [key]: raw });
  return raw;
}
export function parse_principal(
  raw: unknown,
  field: string,
  allow_ticket = false,
): Principal | null {
  if (raw == null) return null;
  if (!record(raw) || Object.keys(raw).sort().join(',') !== 'id,kind')
    throw new PlannerError('validation', `${field} must be a principal object with kind and id`, {
      [field]: raw,
    });
  const choices = allow_ticket ? 'owner, chief, manager, or ticket' : 'owner, chief, or manager';
  if (
    typeof raw.kind !== 'string' ||
    !['owner', 'chief', 'manager', ...(allow_ticket ? ['ticket'] : [])].includes(raw.kind)
  )
    throw new PlannerError('validation', `${field} kind must be ${choices}`, { [field]: raw });
  if (typeof raw.id !== 'string')
    throw new PlannerError('validation', `${field} id must be text`, { [field]: raw });
  if (!raw.id || raw.id !== raw.id.trim())
    throw new PlannerError(
      'validation',
      'principal id must be non-empty and must not contain outer whitespace',
      { [field]: raw },
    );
  const singleton = raw.kind === 'owner' ? 'owner' : raw.kind === 'chief' ? 'chief' : null;
  if (singleton !== null && raw.id !== singleton)
    throw new PlannerError('validation', `${raw.kind} principal id must be ${singleton}`, {
      [field]: raw,
    });
  return { kind: raw.kind, id: raw.id } as Principal;
}
function parse_reviewers(value: unknown) {
  if (!record(value) || Array.isArray(value))
    throw new PlannerError(
      'validation',
      'stage_reviewers must map stage ids to Reviewers or null.',
    );
  return Object.fromEntries(
    Object.entries(value).map(([stage, reviewer]) => [
      stage,
      parse_principal(reviewer, 'stage_reviewers'),
    ]),
  );
}
function parse_manager(raw: unknown): Principal {
  const value = parse_principal(raw, 'manager');
  if (value === null || !['chief', 'manager'].includes(value.kind))
    throw new PlannerError('validation', 'manager must name The Boss or a Manager');
  return value;
}
function required_principal(raw: unknown, field: string): Principal {
  const value = parse_principal(raw, field);
  if (value === null)
    throw new PlannerError('scope_missing', `approval requires ${field}`, { missing: [field] });
  return value;
}
function stated_holder(raw: unknown, field: string): Principal {
  const value = parse_principal(raw, field);
  if (value === null)
    throw new PlannerError('validation', `${field} must be a principal object with kind and id`, {
      [field]: raw,
    });
  return value;
}
function validate_field(workflow: WorkflowDefinition, field: string): void {
  if (!workflow.fields.some((f) => f.id === field))
    throw new PlannerError('validation', 'unknown ticket field', {
      field,
      workflow: workflow.label,
    });
}
export function ticket_creation_options(
  sql: ReadSql,
  raw: Json,
  principal: Principal,
  now: number,
): Parameters<typeof data.resolve_ticket_creation_context>[1] {
  if (Object.keys(raw).some((k) => ['sprint_id', 'manager_id', 'day', 'day_id'].includes(k)))
    throw new PlannerError('validation', 'use manager assignment instead of calendar placement');
  for (const field of Object.keys(raw))
    if (!(TICKET_CREATE_KEYS as readonly string[]).includes(field))
      throw new PlannerError('validation', 'unknown ticket field', { field });
  const worker_type = body_opt_str(raw, 'worker_type'),
    known = configured_worker_type_registry().supported_worker_types();
  if (!(worker_type === null && 'workflow' in raw) && !known.includes(worker_type!))
    throw new PlannerError('validation', 'ticket create requires a known worker type', {
      worker_type,
      worker_types: known,
    });
  const title = body_str(raw, 'title'),
    brief = body_str(raw, 'brief'),
    deadline = body_opt_str(raw, 'deadline'),
    project_name = body_opt_str(raw, 'project'),
    project_id = body_opt_str(raw, 'project_id'),
    blocked_by_ticket_ids = body_str_list(raw, 'blocked_by_ticket_ids'),
    stated_ceiling = body_opt_str(raw, 'ceiling');
  const workflow =
    'workflow' in raw
      ? custom_workflow_from_dict(
          raw.workflow,
          worker_type,
          worker_type
            ? configured_worker_type_registry().require(worker_type).worker_profile.specialist_skill
            : null,
        )
      : undefined;
  const employee_backend =
      'employee_backend' in raw ? body_str(raw, 'employee_backend') : undefined,
    employee_launch_model =
      'employee_launch_model' in raw ? body_str(raw, 'employee_launch_model') : undefined,
    employee_launch_reasoning_effort =
      'employee_launch_reasoning_effort' in raw
        ? body_opt_str(raw, 'employee_launch_reasoning_effort')
        : undefined;
  const manager =
      'manager' in raw
        ? parse_manager(raw.manager)
        : defaultSupervisor(principal, (id) => supervisor(sql, id)),
    project = resolveProject(sql, project_id, project_name);
  return {
    title,
    principal,
    now,
    title_max_chars: TITLE_MAX_CHARS,
    brief,
    project_id: project?.id ?? null,
    deadline,
    starting_branch: body_opt_str(raw, 'starting_branch'),
    manager_id: manager.kind === 'manager' ? manager.id : null,
    manager_kind: manager.kind,
    worker_type,
    workflow,
    machine_id: 'machine_id' in raw ? body_str(raw, 'machine_id') : undefined,
    employee_backend,
    employee_launch_model,
    employee_launch_reasoning_effort,
    blocked_by_ticket_ids,
    stage_review_questions:
      'stage_review_questions' in raw
        ? parse_stage_review_questions(raw.stage_review_questions)
        : undefined,
    stage_reviewers: 'stage_reviewers' in raw ? parse_reviewers(raw.stage_reviewers) : undefined,
    stated_ceiling,
    stated_holder: parse_principal(raw.ceiling_holder, 'ceiling_holder'),
  };
}

export function write_create_ticket(
  sql: TransactionSql,
  raw: Json,
  principal: Principal,
  now: number,
  saved_preset?: TicketWorkflowDefinition,
): Json {
  const options = ticket_creation_options(sql, raw, principal, now);
  const ticket = apply(sql, 'create', {
    ...options,
    workflow: options.workflow && keep_stage_designs(sql, options.workflow),
    saved_preset,
    saved_model: saved_preset !== undefined,
  });
  return ticket_creation_json(sql, ticket, now);
}
/** The fact that the chat which asked for a new Ticket keeps about it. */
export function ticket_created_event(created: Json): TicketCreatedEventPayload {
  return new TicketCreatedEventPayload({
    ticket_id: created.id as string,
    title: created.title as string,
  });
}
export function write_patch_ticket(
  sql: TransactionSql,
  ticket_id: string,
  body: Json,
  principal: Principal,
  now: number,
): Json {
  for (const field of Object.keys(body))
    if (!(TICKET_EDIT_KEYS as readonly string[]).includes(field))
      throw new PlannerError('validation', 'unknown ticket field', { field });
  if (!Object.keys(body).length) throw new PlannerError('validation', 'no ticket fields to update');
  const edit: TicketEdit = {};
  if ('title' in body) edit.title = body_str(body, 'title');
  if ('deadline' in body) edit.deadline = body_opt_str(body, 'deadline');
  if ('starting_branch' in body) edit.starting_branch = body_opt_str(body, 'starting_branch');
  if ('project' in body || 'project_id' in body)
    edit.project_id =
      resolveProject(sql, body_opt_str(body, 'project_id'), body_opt_str(body, 'project'))?.id ??
      null;
  if ('manager' in body) edit.manager = parse_manager(body.manager);
  if ('recap' in body) edit.recap = body_str(body, 'recap');
  if ('stage_reviewers' in body) edit.stage_reviewers = parse_reviewers(body.stage_reviewers);
  if ('expected_stage_reviewers' in body)
    edit.expected_stage_reviewers = parse_reviewers(body.expected_stage_reviewers);
  if ('ceiling' in body) edit.ceiling = body_str(body, 'ceiling');
  if ('ceiling_holder' in body)
    edit.ceiling_holder = stated_holder(body.ceiling_holder, 'ceiling_holder');
  if ('review_note' in body) edit.review_note = body_str(body, 'review_note').trim();
  for (const [key, replaced_key] of [
    ['field_values', 'replaced_field_values'],
    ['filed_texts', 'replaced_filed_texts'],
  ] as const) {
    if (key in body) {
      const raw = body[key];
      if (!record(raw) || !Object.keys(raw).length)
        throw new PlannerError('validation', `${key} requires a non-empty object`);
      const definition = data.read_ticket(sql, ticket_id).workflow,
        values: Record<string, string> = {};
      for (const [field, value] of Object.entries(raw)) {
        if (typeof value !== 'string')
          throw new PlannerError('validation', 'a field value must be a string', { field });
        validate_field(definition, field);
        values[field] = value;
      }
      edit[key] = values;
    }
    if (replaced_key in body) {
      const raw = body[replaced_key];
      if (!record(raw) || Object.values(raw).some((value) => typeof value !== 'string'))
        throw new PlannerError('validation', `${replaced_key} must map fields to text`);
      edit[replaced_key] = raw as Record<string, string>;
    }
  }
  return ticket_json(
    apply(sql, 'edit', ticket_id, {
      edit,
      title_max_chars: TITLE_MAX_CHARS,
      principal,
      now,
    }),
    now,
  );
}
function query_values(request: FastifyRequest): URLSearchParams {
  return new URL(request.url, 'http://panels.invalid').searchParams;
}
function boolean_query(value: string | null, key: string): boolean | null {
  if (value === null) return null;
  if (['1', 'true', 't', 'yes', 'y', 'on'].includes(value.toLowerCase())) return true;
  if (['0', 'false', 'f', 'no', 'n', 'off'].includes(value.toLowerCase())) return false;
  throw new QueryBooleanError(key, value);
}
class QueryBooleanError extends Error {
  readonly key: string;
  readonly value: string;
  constructor(key: string, value: string) {
    super('boolean query');
    this.key = key;
    this.value = value;
  }
  payload() {
    return {
      type: 'bool_parsing',
      loc: ['query', this.key],
      msg: 'Input should be a valid boolean, unable to interpret input',
      input: this.value,
    };
  }
}
/** Both direct creation and schedule setup discover the machine's current model choices. */
export async function discover_ticket_model(database: AreaServices['database'], raw: Json) {
  const type = body_opt_str(raw, 'worker_type');
  const registry = configured_worker_type_registry();
  const profile =
    type && registry.supported_worker_types().includes(type)
      ? registry.require(type).worker_profile
      : undefined;
  const key = body_opt_str(raw, 'employee_backend') ?? profile?.default_backend;
  const preference =
    'employee_launch_model' in raw
      ? body_str(raw, 'employee_launch_model')
      : key === profile?.default_backend
        ? profile?.default_model
        : undefined;
  let body = raw;
  if (key && preference !== undefined) {
    const backend = require_conversation_backend_key(key);
    const destination = database.read((sql) =>
      resolve_destination(sql, body_opt_str(raw, 'machine_id'), backend),
    );
    const model = await discover_model(database, destination.machine_id, backend, preference);
    if (!preference && model) body = { ...raw, employee_launch_model: model };
  }
  return body;
}

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  await app.register(decision_routes, services);
  app.post('/tickets', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const raw = request.body;
    const { principal, conversationId } = services.identity(request);
    const body = await discover_ticket_model(services.database, raw);
    const create = (tx: TransactionSql) =>
      write_create_ticket(tx, body, principal, services.clock.nowUnix());
    return write_with_chat_rows(
      services.conversationSystem,
      conversationId,
      (tx) => {
        const ticket = create(tx);
        return { value: ticket, payloads: [ticket_created_event(ticket)] };
      },
      () => services.database.write(create),
    );
  });
  app.get('/tickets', async (request, reply) => {
    const q = query_values(request),
      last = (k: string) => q.getAll(k).at(-1) ?? null,
      scalar = (k: string) => last(k) ?? undefined,
      array = (k: string) => (q.has(k) ? q.getAll(k) : null);
    let limit: number | undefined,
      offset: number | undefined,
      is_backlogged: boolean | null = null,
      include_terminal = false,
      unblocked = false,
      active = false;
    const failures: unknown[] = [];
    for (const [key, assign] of [
      ['limit', (raw: string | undefined) => (limit = integerQuery(raw, 'limit'))],
      ['offset', (raw: string | undefined) => (offset = integerQuery(raw, 'offset'))],
    ] as const)
      try {
        assign(scalar(key));
      } catch (e) {
        if (e instanceof QueryIntegerError) failures.push(e.payload());
        else throw e;
      }
    try {
      is_backlogged = boolean_query(last('is_backlogged'), 'is_backlogged');
    } catch (e) {
      if (e instanceof QueryBooleanError) failures.push(e.payload());
      else throw e;
    }
    try {
      include_terminal = boolean_query(last('include_terminal'), 'include_terminal') ?? false;
    } catch (e) {
      if (e instanceof QueryBooleanError) failures.push(e.payload());
      else throw e;
    }
    try {
      active = boolean_query(last('active'), 'active') ?? false;
    } catch (e) {
      if (e instanceof QueryBooleanError) failures.push(e.payload());
      else throw e;
    }
    try {
      unblocked = boolean_query(last('unblocked'), 'unblocked') ?? false;
    } catch (e) {
      if (e instanceof QueryBooleanError) failures.push(e.payload());
      else throw e;
    }
    if (failures.length) {
      reply.code(422).send({ detail: failures });
      return;
    }
    const level = parseReadDetail(scalar('detail')),
      id = last('id'),
      machine_id = last('machine_id'),
      scope = last('scope'),
      needs = array('needs'),
      stage = array('stage'),
      exclude_stage = array('exclude_stage'),
      ticket_status = array('ticket_status'),
      exclude_ticket_status = array('exclude_ticket_status'),
      worker_type = array('worker_type'),
      search = last('search'),
      project = last('project'),
      project_id = last('project_id'),
      manager_id = last('manager_id'),
      manager_kind = last('manager_kind');
    const page = { limit: limit ?? DEFAULT_LIST_LIMIT, offset: offset ?? 0 };
    type Read =
      | { rows: Json[]; body: Json }
      | { matches: TicketSummaryMatch[]; filters: TicketListFilters; not_shown: Json | null };
    const read = services.database.read((sql): Read => {
      const given = {
        machine_id,
        unblocked: unblocked || null,
        scope,
        needs,
        stage,
        exclude_stage,
        ticket_status,
        exclude_ticket_status,
        is_backlogged,
        include_terminal: include_terminal || null,
        active: active || null,
        worker_type,
        search,
        project,
        project_id,
        manager_id,
        manager_kind,
        limit,
        offset,
      };
      if (id !== null) {
        requireFullForOne(level);
        rejectParameters('id', given);
        const one = ticket_detail(
          sql,
          id,
          services.clock.nowUnix(),
          requestContext(request, sql).principal,
        );
        return { rows: [one], body: one };
      }
      const resolved = resolveProject(sql, project_id, project);
      if (level === 'full') {
        rejectParameters('detail=full', {
          ...given,
          stage: null,
          project: null,
          project_id: null,
          manager_id: null,
        });
        if (stage !== null && stage.length > 1)
          throw new PlannerError('validation', 'detail=full takes at most one stage', {
            stages: stage,
          });
        const rows = list_tickets(
          sql,
          services.clock.nowUnix(),
          stage?.[0] ?? null,
          resolved?.id ?? null,
          manager_id,
        );
        return { rows, body: { tickets: rows } };
      }
      const by_need = scope !== null || needs !== null || machine_id !== null || unblocked;
      if (!by_need && active && (is_backlogged === true || include_terminal))
        throw new PlannerError('validation', 'active excludes backlogged and terminal Tickets');
      const manager =
        manager_kind !== null || manager_id !== null
          ? parse_manager({
              kind: manager_kind ?? 'manager',
              id: manager_kind === 'chief' && manager_id === null ? 'chief' : manager_id,
            })
          : null;
      const registry = configured_worker_type_registry(),
        terminal = new Set(
          registry.registered_worker_types().map((w) => registry.require(w).stages.at(-1)!.id),
        );
      const requested_terminal = [...new Set(stage ?? [])].filter((s) => terminal.has(s)).sort();
      if (!by_need) {
        // Two callers cannot change with this server: the installed iPhone app and older
        // `panels` CLIs, such as the one a Mac machine runs from its own release. They send the
        // flag parameters, never scope or needs, so this read keeps its old behaviour exactly.
        if (requested_terminal.length && !include_terminal)
          throw new PlannerError('validation', 'terminal stages require include_terminal', {
            stages: requested_terminal,
          });
        for (const [name, values] of [
          ['ticket_status', ticket_status],
          ['exclude_ticket_status', exclude_ticket_status],
        ] as const)
          for (const value of values ?? [])
            if (
              !['empty', 'blocked', 'agent_owned', 'awaiting_approval', 'errored'].includes(value)
            )
              throw new PlannerError('validation', `invalid ${name}`, { [name]: value });
        const result = list_ticket_summaries_by_flags(
          sql,
          page,
          {
            manager,
            ticket_statuses: ticket_status ?? [],
            excluded_ticket_statuses: exclude_ticket_status ?? [],
            is_backlogged,
            include_terminal,
            active,
            stages: stage ?? [],
            excluded_stages: exclude_stage ?? [],
            worker_types: worker_type ?? [],
            search,
          },
          resolved?.id ?? null,
          manager_id,
        );
        return { rows: result.tickets, body: result };
      }
      rejectParameters('scope or needs', {
        ticket_status,
        exclude_ticket_status,
        is_backlogged,
        include_terminal: include_terminal || null,
        active: active || null,
      });
      if (scope !== null && !(TICKET_LIST_SCOPES as readonly string[]).includes(scope))
        throw new PlannerError('validation', 'invalid scope', {
          scope,
          allowed: TICKET_LIST_SCOPES,
        });
      for (const value of needs ?? [])
        if (!(TICKET_NEEDS as readonly string[]).includes(value))
          throw new PlannerError('validation', 'invalid needs', {
            needs: value,
            allowed: TICKET_NEEDS,
          });
      const filters: TicketListFilters = {
        machine_id,
        unblocked,
        manager,
        scope: (scope ?? 'live') as TicketListScope,
        needs: [...new Set(needs ?? [])] as TicketNeed[],
        stages: stage ?? [],
        excluded_stages: exclude_stage ?? [],
        worker_types: worker_type ?? [],
        search,
      };
      if (requested_terminal.length && !['done', 'all'].includes(filters.scope))
        throw new PlannerError('validation', 'terminal stages require scope done or all', {
          stages: requested_terminal,
        });
      checkPage(page);
      const { matches, not_shown } = list_ticket_summaries(
        sql,
        filters,
        resolved?.id ?? null,
        manager_id,
      );
      return { matches, filters, not_shown };
    });
    if ('rows' in read) {
      await add_work_attention(services.database, read.rows);
      return read.body;
    }
    // A live need reads its conversation, so need filtering and ordering precede the page.
    await add_work_attention(
      services.database,
      read.matches.filter((match) => match.row.needs === undefined).map((match) => match.row),
    );
    const result = page_ticket_summaries(read.matches, read.filters.needs, page);
    await add_work_attention(
      services.database,
      result.tickets.filter((row) => !('conversation_signal' in row)),
    );
    return {
      tickets: result.tickets,
      page: read.not_shown ? { ...result.page, not_shown: read.not_shown } : result.page,
    };
  });
  app.get<{ Params: { ticket_id: string } }>('/tickets/:ticket_id/worker-self', async (request) => {
    const body = services.database.read((sql) => {
      const t = data.read_ticket(sql, request.params.ticket_id);
      if (t.conversation_id !== null) {
        const owner = data.read_ticket_by_conversation_id(sql, t.conversation_id);
        if (owner.id !== t.id)
          throw new PlannerError(
            'validation',
            'ticket durable session is owned by another ticket',
            { ticket_id: t.id, conversation_id: t.conversation_id, owner_ticket_id: owner.id },
          );
      }
      return ticket_detail(
        sql,
        t.id,
        services.clock.nowUnix(),
        requestContext(request, sql).principal,
      );
    });
    await add_work_attention(services.database, [body]);
    return body;
  });
  app.patch<{ Params: { ticket_id: string } }>('/tickets/:ticket_id', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const raw = request.body;
    const now = services.clock.nowUnix();
    return services.database.write((tx) =>
      write_patch_ticket(
        tx,
        request.params.ticket_id,
        raw,
        services.identity(request).principal,
        now,
      ),
    );
  });
  app.post<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/propose',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const principal = services.identity(request).principal,
        id = request.params.ticket_id;
      const body = body_str(request.body, 'body'),
        expected_stage = request.body.expected_stage ?? null,
        now = services.clock.nowUnix();
      if (expected_stage !== null && typeof expected_stage !== 'string')
        throw new PlannerError('validation', 'expected_stage must be text');
      const files = request.body.files;
      const uploads = () => new AttachmentUploadService(services.database, services.config.db_path);
      const propose = (tx: TransactionSql) =>
        apply(tx, 'propose', id, {
          body,
          principal,
          now,
          expected_stage,
          files: sent_files(tx, uploads, id, files),
        });
      const answer = ({ ticket, filed_stage, parts }: ReturnType<typeof propose>) => ({
        ...ticket_json(ticket, now),
        filed_stage,
        filed_parts: parts,
      });
      // The chat of the agent that filed it keeps a "Proposal filed" row.
      const { conversationId } = services.identity(request);
      return write_with_chat_rows(
        services.conversationSystem,
        conversationId,
        (tx) => {
          const filed = propose(tx);
          return {
            value: answer(filed),
            payloads: [proposal_filed_event(filed.ticket, filed.filed_stage)],
          };
        },
        () => services.database.write((tx) => answer(propose(tx))),
      );
    },
  );
  for (const [action, is_backlogged] of [
    ['backlog', true],
    ['resume', false],
  ] as const)
    app.post<{ Params: { ticket_id: string } }>(
      `/tickets/:ticket_id/${action}`,
      async (request, reply) => {
        if (!dictionaryBody(request.body, reply)) return;
        const id = request.params.ticket_id,
          now = services.clock.nowUnix();
        const { principal } = services.identity(request);
        services.database.write((tx) =>
          apply(tx, 'backlog', id, { is_backlogged, principal, now }),
        );
        return services.database.read((sql) => ticket_detail(sql, id, now, principal));
      },
    );
  app.get<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/copy-text',
    async (request, reply) => {
      reply.type('text/plain; charset=utf-8');
      return services.database.read((sql) => copy_text(sql, request.params.ticket_id));
    },
  );
  app.get('/review', async () => services.database.read(review_body));
  app.get('/review/queue', async () => services.database.read(read_review_queue));
  app.get<{ Params: { ticket_id: string } }>('/tickets/:ticket_id/workspace', async (request) => {
    const response = services.database.read((sql) =>
      workspace_ticket(sql, request.params.ticket_id, requestContext(request, sql).principal),
    ) as unknown as Json;
    // Valid HTTP responses omit these fields. Resource bodies retain them.
    if (!('integrity_error' in response)) {
      delete response.recap_updated_at;
      delete response.recap_stage_changed;
      delete response.recap_requested_at;
    }
    return response;
  });
  app.get<{ Params: { ticket_id: string; field: string } }>(
    '/tickets/:ticket_id/workspace/fields/:field',
    async (request) =>
      services.database.read((sql) =>
        workspace_field(
          sql,
          request.params.ticket_id,
          request.params.field,
          requestContext(request, sql).principal,
        ),
      ),
  );
};
