import { has_user_rights } from '../../core/authority/user_rights.ts';
import { remove_watches } from '../../watches/lifecycle.ts';
import { isReviewerKind, reviewerLabel } from '../../shared/identity.ts';
import { account_choice, require_account } from '../../agent_accounts/choice.ts';
import { agentReviewerChoice, reviewedStage } from '../../shared/agentReviewer.ts';
import {
  CHIEF_ID,
  ORDINARY_MANAGERS,
  supervisor_with_id,
  ticket_is_archived,
} from '../../managers/supervisors.ts';
import {
  end_messages_without_conversation,
  keep_waiting_messages,
} from '../../message_delivery/data/messages.ts';
import { randomUUID } from 'node:crypto';
import { revoke_agents } from '../../executor/data/agent_revocation.ts';
import { require_sources_handed_off } from '../../measure_sources/responsibility.ts';
import { isAbove, requireAbove, supervisor } from '../../core/authority/service.ts';
import { proposalTarget } from '../../core/authority/logic.ts';
import { normalizeDefaultBranch } from '../../projects/logic/index.ts';
import { same_principal } from '../logic/review_transfer.ts';
import { validate_recap } from '../logic/recap.ts';
import { require_usable_model } from '../../conversation/backend_state.ts';
/** Ticket transitions receive the caller's transaction and never open a second writer. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql, SqlValue } from '../../core/database/contracts.ts';
import { PlannerError, CHIEF, OWNER } from '../../core/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { record_commands, ticket_owners, workflow_commands } from '../../command_approvals/data.ts';
import { newId } from '../../core/ids.ts';
import {
  require_conversation_backend_key,
  require_non_worker_backend,
} from '../../conversation/contracts.ts';
import {
  whole_pick,
  type NamedChoice,
  type RunChoice,
} from '../../conversation/logic/run_choice.ts';
import { configured_worker_type_registry } from '../../worker_types/configuration.ts';
import { add_review_questions, with_review_note } from '../logic/review_questions.ts';
import { validate_workflow } from '../logic/rules/workflow.ts';
import {
  workflow_from_preset,
  workflow_from_row,
  workflow_to_json,
} from '../../worker_types/store.ts';
import type {
  StageDefinition,
  TicketWorkflowDefinition,
  WorkflowDefinition,
} from '../../worker_types/contracts.ts';
import { worker_stage } from '../../worker_types/guidance.ts';
import { text_of } from '../../worker_types/versions.ts';
import type { StageGuidanceText } from '../../shared/workflow.ts';
import { keep_stage_designs } from '../../worker_types/stage_designs.ts';
import { LONG_TEXT } from '../logic/proposal_parts/content.ts';
import { has_unknown_parts, without_part_marks } from '../logic/proposal_parts/plain_text.ts';
import { keep_worker_card } from './worker_cards.ts';
import { forget_notification_subject } from '../../notifications/attention.ts';
import { capture_gate, record_approval } from '../../attention/history.ts';
import * as decision_messages from './decision_messages.ts';
import {
  add_ticket_repository,
  NEVER_STARTED,
  take_project_repositories,
  write_published_repositories,
} from './repositories.ts';
import * as step_attempts from './step_attempts.ts';
import { StoredTicketIntegrityError, TITLE_MAX_CHARS } from '../contracts.ts';
import * as blocks from './blocks.ts';
import {
  filed_card,
  has_current_filed_text,
  keep_filed_text,
  stage_of_field,
} from './filed_texts.ts';
import { end_wait, review_again } from '../../needs/data.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../../message_delivery/data/lifecycles.ts';
import { forget_review_agent, review_agents } from '../../agent_identity/review_agents.ts';
import type { FiledParts } from '../logic/proposal_parts/contracts.ts';
import * as admission from '../logic/admission.ts';
import {
  check_expected_reviews,
  edit_reviews,
  initial_reviews,
  review_plan,
} from '../logic/rules/review_plan.ts';
import { change_stages } from '../logic/rules/stage_changes.ts';
import * as review from '../logic/rules/review.ts';
import { stage_ownership_mode } from '../logic/rules/stages.ts';
import * as turns from '../logic/rules/turns.ts';
import * as codec from '../logic/fields_codec.ts';
import * as decisions from '../logic/rules/decisions.ts';
import * as rounds from '../logic/rules/rounds.ts';
import {
  copies_due,
  may_need_copies,
  record_sent_back_files,
  type SentBackCopies,
} from './sent_back_files.ts';
import { is_one_text, shape_of } from '../logic/proposal_parts/contracts.ts';
import { gating_field } from '../logic/rules/stages.ts';
import * as employee from '../logic/employee_configuration.ts';
import { derive_ticket_status } from '../logic/status_presentation.ts';
import { resolve_destination, ticket_locale } from '../../machines/data.ts';
import { home_machine_id } from '../../machines/home.ts';
import type { Decision } from '../logic/rules/decisions.ts';
import type {
  Ticket,
  TicketEdit,
  StageReviewers,
  TicketFieldApproval,
  PendingTicketProposal,
  ProposalCommandRun,
  EmployeeLaunchConfiguration,
  ResolvedTicketCreationContext,
  SentFiles,
  StepAttempt,
  TicketDeletion,
} from '../contracts.ts';
const equal = isDeepStrictEqual;
const compact = (value: unknown) => JSON.stringify(value);
export const principal_to_json = (p: Principal) => compact({ id: p.id, kind: p.kind });
function stored_principal(value: unknown): Principal {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('stored principal must be an object');
  const p = value as Record<string, unknown>,
    kind = String(p.kind),
    id = String(p.id);
  if (!isReviewerKind(kind) && kind !== 'ticket') throw new Error('unknown principal kind');
  if (!id || id !== id.trim())
    throw new Error('principal id must be non-empty and must not contain outer whitespace');
  if ((kind === 'owner' || kind === 'chief') && id !== kind)
    throw new Error(`${kind} principal id must be ${kind}`);
  return { kind, id } as Principal;
}
function stored_locale(raw: unknown): Ticket['locale'] {
  if (raw === 'vps' || raw === 'external') return raw;
  throw new Error('invalid stored Ticket locale');
}
const field_ids = (t: Ticket) => t.workflow.fields.map((f) => f.id);
const index = (w: TicketWorkflowDefinition, s: string) => {
  const i = w.stages.findIndex((x) => x.id === s);
  if (i < 0) throw new PlannerError('validation', 'stage outside the linear order', { stage: s });
  return i;
};
const terminal = (t: Ticket) => t.workflow.stages[index(t.workflow, t.stage)]!.is_terminal;
function position(w: TicketWorkflowDefinition, stage: string, ceiling: string, historical = false) {
  review.validate_ticket_position(w, stage, ceiling, historical);
}
function holder(sql: ReadSql, p: Principal, ordinary_manager_ids?: ReadonlySet<string>) {
  if (p.kind !== 'manager') return;
  const exists =
    ordinary_manager_ids !== undefined
      ? ordinary_manager_ids.has(p.id)
      : !!sql.get(`SELECT 1 FROM ${ORDINARY_MANAGERS} WHERE id=?`, [p.id]);
  if (!exists) throw new PlannerError('validation', 'ceiling holder does not exist', { holder: p });
}
function review_holder(sql: ReadSql, p: Principal, id: string, manager_id: string) {
  holder(sql, p);
  if (!review.eligible_holder(p, manager_id))
    throw new PlannerError(
      'validation',
      "The Reviewer must be the User, the Ticket's direct supervisor (a Manager or The Boss) or an agent.",
      { holder: p, ticket_id: id },
    );
}
/** A new choice of an agent. A saved one stays, also when its model goes away later. */
function usable_agent(sql: ReadSql, p: Principal, machine_id: string) {
  if (p.kind !== 'agent') return;
  const { backend_key, account_id = null, model } = agentReviewerChoice(p.id)!;
  const program = require_conversation_backend_key(backend_key);
  require_non_worker_backend(program);
  require_account(sql, program, account_id, machine_id);
  require_usable_model(sql, program, model, machine_id, account_id);
}
export const TICKET_STORED_COLUMNS = [
  'id',
  'title',
  'worker_type',
  'workflow_json',
  'employee_backend',
  'employee_launch_model',
  'employee_launch_reasoning_effort',
  'employee_account_id',
  'stage',
  'deadline',
  'starting_branch',
  'without_memory',
  'slowed_down',
  'project_id',
  'manager_id',
  'recap',
  'recap_updated_at',
  'recap_stage_changed',
  'stage_reviewers',
  'ceiling',
  'conversation_id',
  'field_values',
  'field_approvals',
  'created_at',
  'updated_at',
  'pending_proposal',
  'ceiling_holder',
  'proposal_id',
  'is_backlogged',
  'locale',
  'machine_id',
] as const;
type Stored = Record<string, unknown> & {
  id: string;
  title: string;
  workflow_json: string;
  field_values: string;
  field_approvals: string;
  pending_proposal: string | null;
  stage_reviewers: string;
  ceiling_holder: string;
  stage: string;
  ceiling: string;
  has_live_blocker: number;
  integrity_error_reason: string | null;
};
interface OpenAttemptRow {
  readonly attempt_id: number;
  readonly ticket_id: string;
  readonly stage: string;
  readonly state: string;
  readonly error_reason: string | null;
}
interface TicketAuditBatch {
  readonly rows: Stored[];
  readonly open_attempts: Map<string, OpenAttemptRow>;
  readonly ordinary_manager_ids: Set<string>;
  readonly workflows: Map<string, ReturnType<typeof workflow_from_row>>;
}
const TICKET_ROWS = `SELECT ${TICKET_STORED_COLUMNS.map((c) => 't.' + c).join(',')},
       t.integrity_error_reason,
       p.name AS project_name, m.title AS manager_title, m.archived_at AS manager_archived_at,
       EXISTS(SELECT 1 FROM ticket_blocks JOIN tickets blocker ON blocker.id=ticket_blocks.blocking_ticket_id
              WHERE ticket_blocks.blocked_ticket_id=t.id AND blocker.stage != 'done') AS has_live_blocker
     FROM tickets t LEFT JOIN ${ORDINARY_MANAGERS} m ON m.id=t.manager_id
     LEFT JOIN projects p ON p.id=t.project_id`;
function load_ticket_audit_batch(sql: ReadSql): TicketAuditBatch {
  const rows = sql.all<Stored>(`${TICKET_ROWS} ORDER BY t.id`);
  const open_attempts = new Map<string, OpenAttemptRow>();
  const workflows = new Map<string, ReturnType<typeof workflow_from_row>>();
  if (rows.length === 0) return { rows, open_attempts, ordinary_manager_ids: new Set(), workflows };
  for (const attempt of sql.all<OpenAttemptRow>(
    "SELECT attempt_id,ticket_id,stage,state,error_reason FROM ticket_step_attempts WHERE state!='closed'",
  )) {
    if (!open_attempts.has(attempt.ticket_id)) open_attempts.set(attempt.ticket_id, attempt);
  }
  const ordinary_manager_ids = new Set(
    sql.all<{ id: string }>(`SELECT id FROM ${ORDINARY_MANAGERS}`).map((row) => row.id),
  );
  return { rows, open_attempts, ordinary_manager_ids, workflows };
}
function step_attempt_from_open_row(row: OpenAttemptRow): StepAttempt {
  if (!['queued', 'active', 'waiting', 'errored'].includes(row.state))
    throw new Error('invalid stored Step Attempt state');
  return {
    attempt_id: Number(row.attempt_id),
    stage: row.stage,
    state: row.state as StepAttempt['state'],
    error_reason: row.error_reason,
  };
}
export function _ticket_row(sql: ReadSql, id: string): Stored {
  const row = sql.get<Stored>(`${TICKET_ROWS} WHERE t.id=?`, [id]);
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  return row;
}
export function read_ticket(sql: ReadSql, id: string): Ticket {
  return ticket_from_row(sql, _ticket_row(sql, id));
}
function ticket_from_row(sql: ReadSql, r: Stored, batch?: TicketAuditBatch): Ticket {
  let workflow = batch?.workflows.get(r.workflow_json);
  if (!workflow) {
    workflow = workflow_from_row(r);
    batch?.workflows.set(r.workflow_json, workflow);
  }
  position(workflow, r.stage, r.ceiling, true);
  const values = codec.values_from_json(
    r.field_values,
    workflow.fields.map((f) => f.id),
  );
  const pending = codec.proposal_from_json(r.pending_proposal);
  const saved = JSON.parse(r.stage_reviewers);
  const plan = review_plan(workflow, r.stage, saved);
  for (const p of Object.values(plan.stage_reviewers)) if (p !== null) stored_principal(p);
  if (
    r.ceiling !== plan.ceiling ||
    !same_principal(stored_principal(JSON.parse(r.ceiling_holder)), plan.ceiling_holder)
  )
    throw new PlannerError('validation', 'The next review does not match the saved plan.');
  if (pending && !plan.stage_reviewers[r.stage])
    throw new PlannerError('validation', 'A pending proposal needs a Reviewer.');
  const open_row = batch ? batch.open_attempts.get(r.id) : undefined;
  const step_attempt = batch
    ? open_row === undefined
      ? null
      : open_row.state === 'errored' && open_row.error_reason === 'delivery uncertain'
        ? step_attempts.read_open_attempt(sql, r.id)
        : step_attempt_from_open_row(open_row)
    : step_attempts.read_open_attempt(sql, r.id);
  const status = derive_ticket_status({
    has_pending_proposal: pending !== null,
    step_attempt_state: step_attempt?.state ?? null,
    stage_ownership_mode: workflow.stages.find((stage) => stage.id === r.stage)?.ownership_mode,
    has_live_blocker: !!r.has_live_blocker,
  });
  return {
    id: r.id,
    title: r.title,
    worker_type: r.worker_type as string | null,
    workflow,
    employee_backend: String(r.employee_backend),
    employee_launch_model: r.employee_launch_model as string | null,
    employee_launch_reasoning_effort: r.employee_launch_reasoning_effort as string | null,
    employee_account_id: r.employee_account_id as string | null,
    stage: r.stage,
    deadline: r.deadline as string | null,
    starting_branch: r.starting_branch as string | null,
    without_memory: r.without_memory === 1,
    slowed_down: r.slowed_down ? (JSON.parse(r.slowed_down as string) as string[]) : [],
    project_id: r.project_id as string | null,
    project_name: r.project_name as string | null,
    manager_id: String(r.manager_id),
    manager_title: r.manager_title as string | null,
    manager_archived_at: r.manager_archived_at as number | null,
    recap: String(r.recap),
    recap_updated_at: r.recap_updated_at == null ? null : Number(r.recap_updated_at),
    recap_stage_changed: Boolean(r.recap_stage_changed),
    ...plan,
    ticket_status: status,
    step_attempt,
    conversation_id: r.conversation_id as string | null,
    field_values: values,
    field_approvals: codec.approvals_from_json(r.field_approvals, values),
    pending_proposal: pending,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
    locale: stored_locale(r.locale),
    machine_id: String(r.machine_id),
    is_backlogged: !!r.is_backlogged,
    proposal_id: Number(r.proposal_id),
  };
}
export function load_ticket_for_write(sql: ReadSql, id: string): Ticket {
  const reason = sql.get<{
    integrity_error_reason: string | null;
  }>('SELECT integrity_error_reason FROM tickets WHERE id=?', [id]);
  if (reason?.integrity_error_reason)
    throw new StoredTicketIntegrityError(id, reason.integrity_error_reason);
  return checked_ticket(sql, read_ticket(sql, id), false);
}
function checked_ticket(
  sql: ReadSql,
  t: Ticket,
  startup_audit: boolean,
  ordinary_manager_ids?: ReadonlySet<string>,
): Ticket {
  position(t.workflow, t.stage, t.ceiling, startup_audit);
  // An old, ineligible Reviewer must remain visible for repair. Check eligibility on assignment.
  for (const p of Object.values(t.stage_reviewers)) if (p) holder(sql, p, ordinary_manager_ids);
  codec.validate_state(t.field_values, t.pending_proposal, t.stage, {
    worker_type_definition: t.workflow,
  });
  return t;
}
export function read_ticket_by_conversation_id(sql: ReadSql, id: string): Ticket {
  const rows = sql.all<{
    id: string;
  }>(
    'SELECT tickets.id FROM tickets JOIN ticket_conversations ON ticket_conversations.ticket_id=tickets.id WHERE ticket_conversations.conversation_id=? ORDER BY tickets.id',
    [id],
  );
  if (!rows.length)
    throw new PlannerError('not_found', 'no ticket owns this Worker conversation', {
      conversation_id: id,
    });
  if (rows.length > 1)
    throw new PlannerError('validation', 'multiple tickets own this Worker conversation', {
      conversation_id: id,
      ticket_ids: rows.map((r) => r.id),
    });
  return read_ticket(sql, rows[0]!.id);
}
function require_manager_takes_tickets(sql: ReadSql, manager_id: string): void {
  const archived = sql.get<{ title: string }>(
    'SELECT title FROM managers WHERE id=? AND archived_at IS NOT NULL',
    [manager_id],
  );
  if (archived)
    throw new PlannerError(
      'validation',
      `Manager "${archived.title}" is archived. Restore it before you give it a Ticket.`,
      { manager_id },
    );
}
function manager_project(sql: ReadSql, manager_id: string): string | null {
  const row = sql.get<{ project_id: string | null }>('SELECT project_id FROM managers WHERE id=?', [
    manager_id,
  ]);
  if (!row) throw new PlannerError('not_found', 'manager not found', { manager_id });
  return row.project_id;
}
function never_started(sql: ReadSql, ticket_id: string): boolean {
  return !!sql.get(`SELECT 1 FROM tickets WHERE id=? AND ${NEVER_STARTED}`, [ticket_id]);
}
/** A Ticket that waits with the project of its old holder takes the one of its new Manager. */
function project_after_move(sql: ReadSql, t: Ticket, manager_id: string): string | null {
  if (manager_id === t.manager_id) return t.project_id;
  const project_id = manager_project(sql, manager_id);
  const before = manager_project(sql, t.manager_id);
  return project_id !== null && t.project_id === before && never_started(sql, t.id)
    ? project_id
    : t.project_id;
}
function require_same_code(sql: ReadSql, t: Ticket, project_id: string | null): void {
  const repository = (id: string | null) =>
    id === null
      ? null
      : (sql.get<{ repository_url: string }>(
          "SELECT repository_url FROM project_repositories WHERE project_id=? AND ticket_use='main'",
          [id],
        )?.repository_url ?? null);
  if (repository(t.project_id) !== repository(project_id) && !never_started(sql, t.id))
    throw new PlannerError(
      'validation',
      'The Worker of this Ticket has started. Its project can change only to one with the same repository.',
      { project_id },
    );
}
function placement(sql: ReadSql, p: string | null, m: string, blockers: readonly string[] = []) {
  const project_id = manager_project(sql, m);
  if (project_id !== null && p !== project_id)
    throw new PlannerError('validation', 'ticket placement does not match manager');
  if (p !== null && !sql.get('SELECT 1 FROM projects WHERE id=?', [p]))
    throw new PlannerError('validation', 'invalid project_id', { project_id: p });
  if (new Set(blockers).size !== blockers.length)
    throw new PlannerError('ticket_block_invalid', 'Each blocking Ticket must appear only once.');
  for (const b of blockers)
    if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [b]))
      throw new PlannerError(
        'ticket_block_invalid',
        'blocking_ticket_id must be an existing ticket',
        { blocking_ticket_id: b },
      );
}
export interface CreationOptions {
  title: string;
  principal: Principal;
  now: number;
  title_max_chars: number;
  worker_type: string | null;
  workflow?: TicketWorkflowDefinition | null;
  /** Trusted preset copy from the schedule, never a request field. */
  saved_preset?: TicketWorkflowDefinition;
  brief?: string | null;
  starting_branch?: string | null;
  /** Further repositories of the Project that this Ticket needs too, by name. */
  repositories?: string[];
  project_id?: string | null;
  deadline?: string | null;
  /** Absent for The Boss. */
  manager_id?: string;
  machine_id?: string | null;
  employee_backend?: string | null;
  employee_launch_model?: string | null;
  /** Absent keeps the Worker type's effort; null names the model's default. */
  employee_launch_reasoning_effort?: string | null;
  /** Absent or null: nobody named an account, so the default runs. */
  employee_account_id?: string | null;
  model_source_is_historical?: boolean;
  blocked_by_ticket_ids?: string[] | null;
  stage_review_questions?: Record<string, string[]>;
  stage_reviewers?: StageReviewers;
  stated_ceiling?: string | null;
  stated_holder?: Principal | null;
}
export function requested_ticket_launch_configuration(
  worker_type: string | null,
  o: Pick<
    CreationOptions,
    | 'employee_backend'
    | 'employee_launch_model'
    | 'employee_launch_reasoning_effort'
    | 'employee_account_id'
  > = {},
): EmployeeLaunchConfiguration {
  const effort = o.employee_launch_reasoning_effort;
  if (effort != null && (typeof effort !== 'string' || !effort.trim()))
    throw new PlannerError(
      'validation',
      'employee_launch_reasoning_effort must be a nonblank string',
    );
  const named: NamedChoice = {
    backend_key: o.employee_backend ? require_conversation_backend_key(o.employee_backend) : null,
    account_id: o.employee_account_id ?? undefined,
    model: o.employee_launch_model,
    reasoning_effort: effort,
  };
  let base: RunChoice;
  if (worker_type === null) {
    if (!named.backend_key || !named.model?.trim())
      throw new PlannerError(
        'validation',
        'a custom Ticket without a preset requires an explicit backend and model',
      );
    base = {
      backend_key: named.backend_key,
      account_id: null,
      model: named.model,
      reasoning_effort: null,
    };
  } else {
    const profile = configured_worker_type_registry().require(worker_type).worker_profile;
    base = {
      backend_key: require_conversation_backend_key(profile.default_backend),
      account_id: profile.default_account_id ?? null,
      model: profile.default_model,
      reasoning_effort: profile.default_reasoning_effort ?? null,
    };
  }
  // A creator who names another model than the Worker type's, and no effort, gets that
  // model's default: the type's effort was chosen for its own model.
  const other_model =
    named.model != null && named.model.trim() !== '' && named.model !== base.model;
  const choice =
    whole_pick(
      other_model && named.reasoning_effort === undefined
        ? { ...named, reasoning_effort: null }
        : named,
      base,
      { backend_fixed: false },
    ) ?? base;
  return {
    employee_backend: choice.backend_key,
    employee_launch_model: choice.model,
    employee_launch_reasoning_effort: choice.reasoning_effort,
    employee_account_id: choice.account_id,
  };
}
export function resolve_ticket_draft_context(
  sql: ReadSql,
  o: Omit<CreationOptions, 'title' | 'principal' | 'now' | 'title_max_chars'>,
): ResolvedTicketCreationContext {
  admission.validate_deadline(o.deadline ?? null);
  if (o.worker_type !== null) {
    admission.require_creatable_worker_type(o.worker_type);
    configured_worker_type_registry().require(o.worker_type);
  }
  const launch_configuration = requested_ticket_launch_configuration(o.worker_type, o);
  const backend = require_conversation_backend_key(launch_configuration.employee_backend);
  const { machine_id, locale } = resolve_destination(sql, o.machine_id ?? null, backend);
  const employee_account_id = account_choice(
    sql,
    launch_configuration.employee_account_id,
    backend,
    null,
    machine_id,
  );
  launch_configuration.employee_account_id = employee_account_id;
  require_usable_model(
    sql,
    backend,
    launch_configuration.employee_launch_model!,
    machine_id,
    employee_account_id,
  );
  let p = o.project_id ?? null;
  const m = o.manager_id ?? CHIEF_ID;
  if (p === null) p = manager_project(sql, m);
  placement(sql, p, m, o.blocked_by_ticket_ids ?? []);
  require_manager_takes_tickets(sql, m);
  return { locale, machine_id, launch_configuration, project_id: p };
}
/** Who reviews each stage that the Worker type sets, for a Ticket of this supervisor. */
function workflow_reviewers(
  workflow: TicketWorkflowDefinition,
  manager_id: string,
): Record<string, Principal | null> {
  const reviewers: Record<string, Principal | null> = {};
  for (const { id, reviewer } of workflow.stages)
    if (reviewer !== undefined) reviewers[id] = review.stage_reviewer(reviewer, manager_id);
  return reviewers;
}
/** The Ticket has its own review plan, so its stages do not name a Reviewer too. */
function without_reviewers(workflow: TicketWorkflowDefinition): TicketWorkflowDefinition {
  if (workflow.stages.every((s) => s.reviewer === undefined)) return workflow;
  return { ...workflow, stages: workflow.stages.map(({ reviewer: _reviewer, ...s }) => s) };
}
/** Validate and resolve without inserting a Ticket. Creation rechecks these rules at run time. */
export function resolve_ticket_creation_context(tx: ReadSql, o: CreationOptions) {
  const m = o.manager_id ?? CHIEF_ID;
  admission.validate_title(o.title, o.title_max_chars);
  admission.validate_deadline(o.deadline ?? null);
  let workflow = o.workflow;
  let preset: TicketWorkflowDefinition | undefined;
  if (!workflow) {
    if (o.worker_type === null)
      throw new PlannerError('validation', 'a Ticket requires a preset or custom workflow');
    preset =
      o.saved_preset ??
      workflow_from_preset(configured_worker_type_registry().require(o.worker_type));
    workflow = preset;
  } else if (workflow.specialist_skill !== null)
    throw new PlannerError('validation', 'a custom workflow cannot select a specialist skill');
  const set_reviewers = workflow_reviewers(workflow, m);
  workflow = without_reviewers(workflow);
  if (o.stage_review_questions) workflow = add_review_questions(workflow, o.stage_review_questions);
  validate_workflow(workflow, 'new');
  if (o.stated_ceiling != null) admission.validate_creation_ceiling(o.stated_ceiling);
  const id = newId('t'),
    context = resolve_ticket_draft_context(tx, o),
    initial = workflow.stages[0]!.id;
  let plan: StageReviewers;
  if (o.stage_reviewers) {
    if (o.principal.kind === 'ticket')
      throw new PlannerError('validation', 'A Worker must leave the ceiling at Brief.');
    if (o.stated_ceiling != null || o.stated_holder != null)
      throw new PlannerError('validation', 'Use either stage_reviewers or the ceiling shortcut.');
    plan = { ...o.stage_reviewers };
  } else {
    const p = o.stated_holder ?? (review.eligible_holder(o.principal, m) ? o.principal : null);
    if (!p)
      throw new PlannerError(
        'validation',
        "Set ceiling_holder to the User, the Ticket's direct supervisor or an agent.",
        { missing: ['ceiling_holder'] },
      );
    const cap =
      o.stated_ceiling == null ? initial : review.resolve_ceiling(workflow, o.stated_ceiling);
    admission.validate_creation_ceiling(cap);
    if (o.principal.kind === 'ticket')
      admission.validate_worker_creation(o.brief, cap, m, supervisor(tx, o.principal.id));
    plan = initial_reviews(workflow, cap, p);
    // A Worker must name who reviews its Brief, so its name decides nothing about later stages.
    if (o.principal.kind === 'ticket' || (o.stated_ceiling == null && o.stated_holder == null))
      Object.assign(plan, set_reviewers);
    // The explicit Brief Reviewer takes precedence over the Worker type.
    if (o.principal.kind === 'ticket') plan[initial] = p;
  }
  const { ceiling, ceiling_holder } = review_plan(workflow, initial, plan);
  admission.validate_creation_ceiling(ceiling);
  for (const p of Object.values(plan))
    if (p) {
      review_holder(tx, p, id, m);
      usable_agent(tx, p, context.machine_id);
    }
  if (o.starting_branch != null) normalizeDefaultBranch(o.starting_branch);
  return { id, m, workflow, preset, context, initial, plan, ceiling, ceiling_holder };
}
function record_ticket_commands(
  tx: TransactionSql,
  ticket: Pick<Ticket, 'id' | 'worker_type' | 'workflow'>,
  { principal, now }: { principal: Principal; now: number },
  before: Ticket['workflow'] | null,
): void {
  const [own, ...also] = ticket_owners(ticket);
  record_commands(tx, own, workflow_commands(ticket.workflow.stages), {
    author: principal,
    now,
    before: workflow_commands(before?.stages ?? []),
    also,
  });
}
export function create_ticket(tx: TransactionSql, o: CreationOptions): Ticket {
  const { id, m, workflow, context, initial, plan, ceiling, ceiling_holder } =
    resolve_ticket_creation_context(tx, o);
  let stage = initial;
  const values: Record<string, string> = {},
    approvals: Record<string, TicketFieldApproval> = {};
  let proposal: PendingTicketProposal | null = null;
  if (o.brief?.trim()) {
    if (plan[initial] === null) {
      delete plan[initial];
      stage = workflow.stages[1]!.id;
      values.brief = o.brief;
      approvals.brief = { method: 'auto_accept', principal: null, display_label: 'Auto-accepted' };
    } else
      proposal = {
        field: 'brief',
        body: o.brief,
        proposed_by: admission.brief_author(o.principal),
        created_at: o.now,
      };
  }
  const launch = context.launch_configuration;
  tx.run(
    "INSERT INTO tickets (id,title,worker_type,workflow_json,employee_backend,employee_launch_model,employee_launch_reasoning_effort,employee_account_id,stage,deadline,project_id,manager_id,recap,stage_reviewers,ceiling,ceiling_holder,conversation_id,field_values,field_approvals,pending_proposal,proposal_id,created_at,updated_at,locale,machine_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, '',?,?,?,NULL,?,?,?,?,?,?,?,?)",
    [
      id,
      o.title,
      o.worker_type,
      workflow_to_json(workflow),
      launch.employee_backend,
      launch.employee_launch_model,
      launch.employee_launch_reasoning_effort,
      launch.employee_account_id,
      stage,
      o.deadline ?? null,
      context.project_id,
      m,
      JSON.stringify(plan),
      ceiling,
      principal_to_json(ceiling_holder),
      codec.values_to_json(values),
      codec.approvals_to_json(approvals),
      codec.proposal_to_json(proposal),
      Number(proposal !== null),
      o.now,
      o.now,
      context.locale,
      context.machine_id,
    ],
  );
  if (o.starting_branch != null)
    tx.run('UPDATE tickets SET starting_branch=? WHERE id=?', [
      normalizeDefaultBranch(o.starting_branch),
      id,
    ]);
  take_project_repositories(tx, id, context.project_id, o.now);
  for (const name of o.repositories ?? [])
    add_ticket_repository(tx, id, { project_id: context.project_id, name, now: o.now });
  if (o.brief?.trim()) {
    const { plain } = keep_filed_text(tx, {
      ticket_id: id,
      ticket: null,
      stage: stage_of_field(workflow, 'brief')!,
      body: o.brief,
      files: null,
      principal: o.principal,
      no_files: 'A new Ticket cannot take files. Leave its Brief empty, and its Worker writes it.',
    });
    if (plain !== o.brief)
      tx.run('UPDATE tickets SET field_values=?,pending_proposal=? WHERE id=?', [
        codec.values_to_json(proposal ? values : { ...values, brief: plain }),
        codec.proposal_to_json(proposal && { ...proposal, body: plain }),
        id,
      ]);
  }
  record_ticket_commands(tx, { id, worker_type: o.worker_type, workflow }, o, null);
  step_attempts.open_next_attempt(tx, id, o.now);
  for (const b of o.blocked_by_ticket_ids ?? []) blocks.add_ticket_block(tx, b, id, o.now);
  return load_ticket_for_write(tx, id);
}
export function _apply_decision(
  tx: TransactionSql,
  t: Ticket,
  d: Decision,
  now: number,
  o: {
    newly_filed_proposal?: boolean;
    title?: string;
  } = {},
): Ticket {
  holder(tx, d.ceiling_holder);
  position(t.workflow, d.stage, d.ceiling);
  codec.validate_state(d.field_values, d.pending_proposal, d.stage, {
    worker_type_definition: t.workflow,
  });
  const blocked = tx.all<{
    blocked_ticket_id: string;
  }>(
    'SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? ORDER BY blocked_ticket_id',
    [t.id],
  );
  if ((t.stage !== 'done') !== (d.stage !== 'done') && d.stage !== 'done')
    for (const b of blocked)
      if (blocks.would_create_active_ticket_block_cycle(tx, t.id, b.blocked_ticket_id))
        throw new PlannerError(
          'ticket_block_cycle',
          'ticket stage change would activate a Ticket block cycle',
          { blocking_ticket_id: t.id, blocked_ticket_id: b.blocked_ticket_id },
        );
  const stored = _ticket_row(tx, t.id);
  const review_ended =
    d.stage !== t.stage || !equal(d.stage_reviewers[t.stage], t.stage_reviewers[t.stage]);
  tx.run(
    'UPDATE tickets SET title=?,field_values=?,field_approvals=?,pending_proposal=?,proposal_id=proposal_id+?,done_at=CASE WHEN stage<>? THEN ? ELSE done_at END,stage=?,stage_reviewers=?,workflow_json=?,ceiling=?,ceiling_holder=?,updated_at=?,recap_stage_changed=? WHERE id=?',
    [
      o.title ?? t.title,
      codec.replace_declared_values(stored.field_values, d.field_values, field_ids(t)),
      codec.replace_declared_approvals(stored.field_approvals, d.field_approvals, field_ids(t)),
      codec.proposal_to_json(d.pending_proposal),
      Number(!!o.newly_filed_proposal && d.pending_proposal !== null),
      d.stage,
      d.stage === 'done' ? now : null,
      d.stage,
      JSON.stringify(d.stage_reviewers),
      // An approval ends the review. A send-back by the User also takes it.
      review_ended ? workflow_after_review(t) : stored.workflow_json,
      d.ceiling,
      principal_to_json(d.ceiling_holder),
      now,
      Number(
        t.recap_stage_changed ||
          // A send back leaves the work at the same stage, in a new round.
          (rounds.newest_round_id(t.workflow, t.stage) !== d.stage && !!t.recap.trim()),
      ),
      t.id,
    ],
  );
  if (d.stage !== t.stage) {
    if (d.stage === 'done') step_attempts.end_for_done(tx, t.id, now);
    else step_attempts.open_next_attempt(tx, t.id, now);
  }
  if ((t.stage !== 'done') !== (d.stage !== 'done'))
    for (const b of blocked) {
      if (d.stage === 'done')
        tx.run('DELETE FROM ticket_blocks WHERE blocking_ticket_id=? AND blocked_ticket_id=?', [
          t.id,
          b.blocked_ticket_id,
        ]);
      blocks.touch_blocked_ticket(tx, b.blocked_ticket_id, now);
    }
  return read_ticket(tx, t.id);
}
export function file_current_proposal(
  tx: TransactionSql,
  id: string,
  o: {
    body: string;
    principal: Principal;
    now: number;
    /** Refuse the proposal when the Ticket is not at this Stage. Takes the Stage or its field. */
    expected_stage?: string | null;
    /** The last decision note that the agent read, by its proposal. Missing from an older CLI. */
    read_note?: number | null;
    /** The files that the text names, when the sender could send them. */
    files?: SentFiles | null;
    /** The command run whose output this is. A Worker's own proposal has none. */
    command_run?: ProposalCommandRun & { attempt_id: number };
    /** The parts and the look that the Worker designed for this proposal. */
    card?: unknown;
  },
): { ticket: Ticket; parts: FiledParts | null } {
  requireAbove(tx, o.principal, proposalTarget(id));
  let t = load_ticket_for_write(tx, id);
  if (copies_due(t))
    throw new PlannerError(
      'retry_later',
      'Not filed. Regular Staff still copies the files of the proposal that was sent back. Read staff ticket show --decision first. Wait for any User discussion to end before retrying.',
    );
  const wrong_stage =
    o.expected_stage != null &&
    o.expected_stage !== t.stage &&
    (o.expected_stage !== gating_field(t.workflow, t.stage) ||
      t.workflow.stages.some((stage) => stage.id === o.expected_stage));
  // A command reads its notes from its run, so nobody who files for it can lack a message.
  const command_stage =
    stage_ownership_mode(t.stage, { worker_type_definition: t.workflow }) === 'command';
  let unread = command_stage ? [] : step_attempts.unread_decisions(tx, t);
  const names_last_note =
    unread.at(-1)?.proposal_id === o.read_note &&
    unread.every((note) => note.delivery === 'delivered' || note.attachment_count === 0);
  // An older CLI cannot name a note, and Regular Staff does not start its step again after the turn. So a
  // delivered note counts. Remove this when no joined machine runs a release from before this one.
  const older_cli = o.read_note === undefined;
  if (names_last_note) unread = [];
  else if (older_cli) unread = unread.filter((note) => note.delivery !== 'delivered');
  if (wrong_stage || unread.length)
    throw new PlannerError(
      'validation',
      decision_messages.not_filed_text({
        ticket_id: id,
        wrong_stage: wrong_stage
          ? `The Ticket is at Stage ${t.stage}, not ${o.expected_stage}.`
          : null,
        unread,
        names_notes: !older_cli,
      }),
      {
        ...(wrong_stage ? { stage: t.stage, expected_stage: o.expected_stage } : {}),
        ...(unread.length ? { proposal_id: unread.at(-1)!.proposal_id } : {}),
      },
    );
  if (!command_stage) step_attempts.all_notes_read(tx, id);
  const stage = t.workflow.stages.find((one) => one.id === t.stage)!;
  const designed_text = o.files?.get(LONG_TEXT)?.text() ?? o.body;
  const designed = keep_worker_card(tx, stage, { card: o.card, text: designed_text });
  if (!command_stage && has_unknown_parts(shape_of(designed.stage), designed_text))
    throw new PlannerError(
      'validation',
      'Not filed. The text has === lines, but no card came with it, and this Stage has no parts. File it again with --card FILE, or as one text without === lines.',
    );
  if (designed.stage !== stage) {
    const stages = t.workflow.stages.map((one) => (one === stage ? designed.stage : one));
    t = { ...t, workflow: { ...t.workflow, stages } };
    tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [workflow_to_json(t.workflow), id]);
  }
  // The Ticket keeps the plain text, so every reader of a proposal finds it there.
  const { plain, parts } = keep_filed_text(tx, {
    ticket_id: id,
    ticket: t,
    stage: designed.stage,
    body: o.body,
    files: o.files ?? null,
    principal: o.principal,
    no_files: o.command_run
      ? 'A command cannot send files. It can print HTML in its output.'
      : 'Update this machine: its version cannot send files with a proposal.',
    replaces_all: o.command_run !== undefined || designed.are_parts_new,
  });
  const d = decisions.decide_file_proposal(t, {
    body: plain,
    principal: o.principal,
    now: o.now,
    worker_type_definition: t.workflow,
    command_run:
      o.command_run === undefined
        ? undefined
        : {
            run_record: o.command_run.run_record,
            checkout_changed: o.command_run.checkout_changed,
          },
  });
  const updated = _apply_decision(tx, t, d, o.now, { newly_filed_proposal: true });
  // Filing the proposal ends the attempt. An auto-accept already opened the next stage's one.
  if (updated.stage === t.stage) step_attempts.close_open_attempt(tx, id, o.now);
  return { ticket: load_ticket_for_write(tx, id), parts };
}
export function file_proposal_with_stage(
  tx: TransactionSql,
  id: string,
  o: Parameters<typeof file_current_proposal>[2],
): { ticket: Ticket; filed_stage: string; parts: FiledParts | null } {
  const filed_stage = load_ticket_for_write(tx, id).stage;
  return { ...file_current_proposal(tx, id, o), filed_stage };
}
function explicit_approval(sql: ReadSql, p: Principal, done = 'Approved'): TicketFieldApproval {
  const principal = p.kind === 'reviewer' ? reviewedStage(p.id).agent : p;
  const name =
    principal.kind === 'manager'
      ? sql.get<{ title: string }>('SELECT title FROM managers WHERE id=?', [p.id])?.title
      : reviewerLabel(principal);
  if (!name) throw new PlannerError('not_found', 'approving manager not found');
  return { method: 'explicit_accept', principal, display_label: `${done} by ${name}` };
}
/** A decision names the proposal it decides, and that proposal must still be parked. */
function require_parked(t: Ticket, proposal_id: number | bigint): void {
  if (t.pending_proposal === null || BigInt(t.proposal_id) !== BigInt(proposal_id))
    throw new PlannerError(
      'validation',
      'the visible proposal changed; read it again before deciding',
      { ticket_id: t.id },
    );
}
export interface AcceptOptions {
  field?: string;
  kickoff_title?: string;
  principal: Principal;
  now: number;
  next_ceiling?: string | null;
  next_holder?: Principal | null;
  proposal_id: number | bigint;
  message?: string | null;
  decision_id: string;
}
export function accept_proposal(
  tx: TransactionSql,
  id: string,
  fieldOrOptions: string | AcceptOptions,
  options?: AcceptOptions,
): Ticket {
  const o = typeof fieldOrOptions === 'string' ? options! : fieldOrOptions,
    field = typeof fieldOrOptions === 'string' ? fieldOrOptions : o.field!;
  const t = load_ticket_for_write(tx, id);
  decision_messages.validate_request(o.message ?? null, o.proposal_id);
  let request_ceiling = o.next_ceiling ?? null;
  if (
    request_ceiling !== null &&
    request_ceiling !== 'none' &&
    !t.workflow.stages.some((s) => s.id === request_ceiling)
  ) {
    const alias = t.workflow.stages.find((s) => s.gating_field === request_ceiling);
    if (!alias)
      throw new PlannerError('scope_invalid', 'unknown next_ceiling', {
        next_ceiling: request_ceiling,
      });
    request_ceiling = alias.id;
  }
  require_parked(t, o.proposal_id);
  if (o.next_holder) {
    review_holder(tx, o.next_holder, id, t.manager_id);
    usable_agent(tx, o.next_holder, t.machine_id);
  }
  const approval = explicit_approval(tx, o.principal);
  const d = decisions.decide_accept(t, {
    field,
    next_ceiling: request_ceiling,
    next_holder: o.next_holder ?? null,
    worker_type_definition: t.workflow,
    approval,
  });
  review_holder(tx, d.ceiling_holder, id, t.manager_id);
  if (o.kickoff_title !== undefined && o.kickoff_title !== t.title)
    admission.validate_title(o.kickoff_title, TITLE_MAX_CHARS);
  const note = decision_messages.note_text(tx, t, {
    action: 'approved',
    field,
    principal: o.principal,
    message: o.message ?? null,
    proposal_id: o.proposal_id,
  });
  _apply_decision(tx, t, d, o.now, { title: o.kickoff_title });
  step_attempts.add_decision_note(tx, id, { operation_id: o.decision_id, text: note });
  record_approval(tx, {
    ticket_id: id,
    field,
    principal: approval.principal!,
    method: 'explicit_accept',
    now: o.now,
  });
  return load_ticket_for_write(tx, id);
}
export function reject_proposal(
  tx: TransactionSql,
  id: string,
  o: {
    message: string | null;
    has_attachments: boolean;
    principal: Principal;
    now: number;
    expected_proposal?: PendingTicketProposal | null;
    proposal_id: number | bigint;
    decision_id: string;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  const field = t.workflow.stages[index(t.workflow, t.stage)]!.gating_field;
  decision_messages.validate_request(o.message, o.proposal_id);
  require_parked(t, o.proposal_id);
  if (o.expected_proposal && !equal(t.pending_proposal, o.expected_proposal))
    throw new PlannerError('validation', 'proposal changed before revision guidance was applied', {
      ticket_id: id,
      field: t.workflow.stages[index(t.workflow, t.stage)]!.gating_field,
    });
  const { planned, decision } = decisions.decide_reject(t, {
    principal: o.principal,
    worker_type_definition: t.workflow,
    has_attachments: o.has_attachments,
    approval: {
      ...explicit_approval(tx, o.principal, 'Sent back'),
      method: 'sent_back',
      sent_back: {
        operation_id: o.decision_id,
        ...(o.has_attachments || may_need_copies(tx, t) ? { copies_due: true } : {}),
      },
    },
  });
  const note = decision_messages.note_text(tx, t, {
    action: 'sent back',
    field: field!,
    principal: o.principal,
    message: o.message,
    proposal_id: o.proposal_id,
  });
  // The new stage opens the attempt that brings the note.
  _apply_decision(tx, planned, decision, o.now);
  step_attempts.add_decision_note(tx, id, { operation_id: o.decision_id, text: note });
  return load_ticket_for_write(tx, id);
}
/** The stages before a change, so that the Worker hears of it with its next message. */
function remember_known_stages(tx: TransactionSql, before: Ticket): void {
  tx.run(
    'UPDATE ticket_conversations SET known_stages=? WHERE conversation_id=? AND known_stages IS NULL',
    [stages_for_worker(before.workflow), before.conversation_id],
  );
}
interface TakenBackGuidance {
  /** The stage as its Worker type has it now. */
  readonly stage: StageDefinition;
  readonly taken_back: readonly StageGuidanceText[];
}
/** The open Tickets that did not start this stage, and have exactly one of these texts for it. */
export function tickets_with_guidance(
  sql: ReadSql,
  worker_type: string,
  { stage, taken_back }: TakenBackGuidance,
): string[] {
  const text = ({ learned, instructions, review_questions }: StageGuidanceText) =>
    JSON.stringify([learned, instructions, review_questions]);
  const old = new Set(taken_back.map(text));
  old.delete(text(text_of(stage)));
  return sql
    .all<{ id: string; stage: string }>(
      `SELECT tickets.id,copy.value AS stage FROM tickets,
         json_each(tickets.workflow_json,'$.stages') copy,
         json_each(tickets.workflow_json,'$.stages') present
       WHERE tickets.worker_type=? AND tickets.integrity_error_reason IS NULL
         AND json_extract(copy.value,'$.id')=? AND json_extract(present.value,'$.id')=tickets.stage
         AND (copy.key>present.key OR (copy.key=present.key AND tickets.pending_proposal IS NULL
           AND NOT EXISTS(SELECT 1 FROM ticket_step_attempts a WHERE a.ticket_id=tickets.id
             AND a.stage=tickets.stage AND a.opener_message_id IS NOT NULL
             AND NOT (a.state='closed' AND a.opener_dispatch='prepared'))))
       ORDER BY tickets.id`,
      [worker_type, stage.id],
    )
    .filter((row) => old.has(text(text_of(JSON.parse(row.stage) as StageDefinition))))
    .map(({ id }) => id);
}
export function take_back_guidance(
  tx: TransactionSql,
  worker_type: string,
  o: TakenBackGuidance & { now: number },
): void {
  const { learned, instructions, review_questions, version } = o.stage;
  for (const id of tickets_with_guidance(tx, worker_type, o)) {
    const t = load_ticket_for_write(tx, id);
    const stages = t.workflow.stages.map((stage) => {
      if (stage.id !== o.stage.id) return stage;
      const { learned: _learned, ...rest } = stage;
      return {
        ...rest,
        ...(learned ? { learned } : {}),
        instructions,
        review_questions,
        version,
      };
    });
    tx.run('UPDATE tickets SET workflow_json=?,updated_at=? WHERE id=?', [
      workflow_to_json({ ...t.workflow, stages }),
      o.now,
      id,
    ]);
    remember_known_stages(tx, t);
  }
}
/** False when the Ticket has nothing to do after a fail, or did it often enough. */
export function continue_after_fail(
  tx: TransactionSql,
  id: string,
  o: { body: string; now: number },
): boolean {
  const t = load_ticket_for_write(tx, id);
  const next = decisions.decide_after_fail(t, o.body);
  if (next === null) return false;
  _apply_decision(tx, next.planned, next.decision, o.now);
  remember_known_stages(tx, t);
  return true;
}
/** The copies of a sent back proposal are made, so its next round can start. */
export function finish_sent_back_files(
  tx: TransactionSql,
  id: string,
  o: SentBackCopies & { now: number },
): boolean {
  return record_sent_back_files(tx, load_ticket_for_write(tx, id), o, o.now);
}
export function set_ticket_backlog(
  tx: TransactionSql,
  id: string,
  o: {
    is_backlogged: boolean;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  if (terminal(t))
    throw new PlannerError('validation', 'terminal Tickets cannot change backlog state');
  if (t.is_backlogged !== o.is_backlogged)
    tx.run('UPDATE tickets SET is_backlogged=?,updated_at=? WHERE id=?', [
      Number(o.is_backlogged),
      o.now,
      id,
    ]);
  return load_ticket_for_write(tx, id);
}
/** A note belongs to one Reviewer's review, so a move or the end of the review replaces it. */
function workflow_after_review(t: Ticket): string {
  return workflow_to_json(with_review_note(t.workflow, t.stage, ''));
}
/** What a Worker gets of the stages, as its conversation remembers them. */
export const stages_for_worker = (workflow: WorkflowDefinition): string =>
  compact(workflow.stages.map(worker_stage));
/** The Ticket with its new stages and their Reviewers, and the rest of the edit. */
function with_changed_stages(
  tx: TransactionSql,
  t: Ticket,
  edit: TicketEdit,
  supervisor: Principal,
): { planned: Ticket; rest: TicketEdit } {
  check_expected_reviews(t.stage_reviewers, edit.expected_stage_reviewers);
  const changed = change_stages(t, edit, supervisor);
  // Only new stages. An edit does not check the saved design of another stage again.
  const given = changed.workflow.stages.filter((s) => !t.workflow.stages.includes(s));
  const kept = new Map(keep_stage_designs(tx, { stages: given }).stages.map((s) => [s.id, s]));
  const workflow = {
    ...changed.workflow,
    stages: changed.workflow.stages.map((s) => kept.get(s.id) ?? s),
  };
  const { expected_stage_reviewers: _checked, stage_reviewers, ...rest } = edit;
  // The review of a removed stage already moved, so a Reviewer for that stage has no effect.
  const removed = (stage: string) =>
    t.workflow.stages.some((s) => s.id === stage) && !workflow.stages.some((s) => s.id === stage);
  return {
    planned: { ...t, workflow, ...review_plan(workflow, t.stage, changed.stage_reviewers) },
    rest: {
      ...rest,
      ...(stage_reviewers && {
        stage_reviewers: Object.fromEntries(
          Object.entries(stage_reviewers).filter(([stage]) => !removed(stage)),
        ),
      }),
    },
  };
}
function write_ticket_edit(
  tx: TransactionSql,
  t: Ticket,
  now: number,
  changes: Record<string, SqlValue>,
  manager_id: string,
  edit: TicketEdit = {},
  /** Who wrote the note. Absent for the User. */
  note_by?: string,
): Ticket {
  if (manager_id !== t.manager_id) {
    require_manager_takes_tickets(tx, manager_id);
    changes.manager_id = manager_id;
  }
  const { project_id = t.project_id } = changes as { project_id?: string | null };
  if (project_id !== t.project_id && never_started(tx, t.id))
    take_project_repositories(tx, t.id, project_id, now);

  const { planned, rest } =
    edit.add_stages || edit.remove_stages
      ? with_changed_stages(tx, t, edit, supervisor_with_id(manager_id))
      : { planned: t, rest: edit };
  const plan = edit_reviews(planned, rest, manager_id);
  if (edit.ceiling_holder) {
    review_holder(tx, edit.ceiling_holder, t.id, manager_id);
    usable_agent(tx, edit.ceiling_holder, t.machine_id);
  }
  for (const [stage, p] of Object.entries(plan.stage_reviewers))
    if (
      p &&
      (Object.hasOwn(edit.stage_reviewers ?? {}, stage) || !equal(p, t.stage_reviewers[stage]))
    ) {
      review_holder(tx, p, t.id, manager_id);
      if (!equal(p, t.stage_reviewers[stage])) usable_agent(tx, p, t.machine_id);
    }
  const moved = Object.keys(plan.stage_reviewers).filter(
    (stage) => !equal(plan.stage_reviewers[stage], t.stage_reviewers[stage]),
  );
  const review_moved = moved.includes(t.stage);
  const named = Object.keys(edit.stage_reviewers ?? {});
  const noted = named.length === 1 ? named[0]! : t.stage;
  const next = plan.stage_reviewers[noted];
  if (
    edit.review_note &&
    !(moved.includes(noted) && next && (note_by !== undefined || next.kind !== 'owner'))
  )
    throw new PlannerError(
      'validation',
      'A review note goes with a move of one review to The Boss, a Manager or an agent.',
    );
  if (moved.length)
    changes.workflow_json = workflow_to_json(
      moved.reduce(
        (workflow, stage) =>
          with_review_note(
            workflow,
            stage,
            stage === noted ? (edit.review_note ?? '') : '',
            note_by,
          ),
        planned.workflow,
      ),
    );
  else if (planned !== t) changes.workflow_json = workflow_to_json(planned.workflow);
  // A stage that only moves can change which review is next.
  if (!equal(plan.stage_reviewers, t.stage_reviewers) || plan.ceiling !== t.ceiling) {
    changes.stage_reviewers = JSON.stringify(plan.stage_reviewers);
    changes.ceiling = plan.ceiling;
    changes.ceiling_holder = principal_to_json(plan.ceiling_holder);
  }
  const stages_changed =
    planned !== t &&
    !equal(
      planned.workflow.stages.map((s) => s.id),
      t.workflow.stages.map((s) => s.id),
    );
  if (
    t.pending_proposal &&
    (stages_changed || !same_principal(plan.ceiling_holder, t.ceiling_holder))
  )
    changes.proposal_id = t.proposal_id + 1;
  if (!Object.keys(changes).length) return t;
  tx.run(
    `UPDATE tickets SET ${Object.keys(changes)
      .map((k) => k + '=?')
      .join(',')},updated_at=? WHERE id=?`,
    [...Object.values(changes), now, t.id],
  );
  if (planned !== t) remember_known_stages(tx, t);
  return load_ticket_for_write(tx, t.id);
}
/** Keep the new text of a settled result. Returns its plain text. */
function edit_filed_text(
  tx: TransactionSql,
  t: Ticket,
  { field, body, parts }: { field: string; body: string; parts: boolean },
  e: TicketEdit,
  { principal, now }: { principal: Principal; now: number },
): string {
  const stage = stage_of_field(t.workflow, field);
  if (parts) {
    const filed = filed_card(tx, t, field);
    if (!filed) throw new PlannerError('validation', 'This result has no parts.', { field });
    if (e.replaced_filed_texts?.[field] !== filed.editable_text)
      throw new PlannerError('validation', 'the field changed since you read it; read it again', {
        field,
      });
  } else {
    // The result would lose its parts, and with them its card.
    if (has_current_filed_text(tx, t, field))
      throw new PlannerError('validation', 'This result has parts. Text cannot replace it.');
    if (!stage || !is_one_text(shape_of(stage))) return body;
  }
  return keep_filed_text(tx, {
    ticket_id: t.id,
    ticket: t,
    stage: stage!,
    body,
    files: null,
    principal,
    no_files: 'An edit cannot bring a new file.',
    edited_at: now,
  }).plain;
}
export function edit_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    edit: TicketEdit;
    title_max_chars: number;
    principal: Principal;
    now: number;
    recap_requested?: boolean;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id),
    e = o.edit;
  if (o.principal.kind === 'reviewer') {
    require_held_review(t, o.principal);
    const next = e.stage_reviewers?.[t.stage];
    if (!next || Object.keys(e.stage_reviewers!).length !== 1)
      throw new PlannerError('agent_forbidden', 'You can move only the review that waits for you.');
    // Two agents could pass one review between them without end.
    if (next.kind === 'agent')
      throw new PlannerError(
        'agent_forbidden',
        `You can move this review only to the User or to ${supervisor_with_id(t.manager_id).kind === 'chief' ? 'The Boss' : 'the Manager'} of the Ticket.`,
      );
  } else if (e.review_note && !has_user_rights(o.principal))
    throw new PlannerError('agent_forbidden', 'Only the User or The Boss can write a review note.');
  const title = e.title ?? t.title,
    deadline = 'deadline' in e ? e.deadline! : t.deadline;
  let manager_id = 'manager_id' in e ? (e.manager_id ?? CHIEF_ID) : t.manager_id;
  if (e.manager) {
    if ('manager_id' in e) throw new PlannerError('validation', 'use only manager for assignment');
    admission.validate_manager(e.manager);
    manager_id = e.manager.id;
  }
  const moved_project = project_after_move(tx, t, manager_id);
  const project_id = 'project_id' in e ? e.project_id! : moved_project;
  if (title !== t.title) admission.validate_title(title, o.title_max_chars);
  admission.validate_deadline(deadline);
  if (project_id !== t.project_id) {
    placement(tx, project_id, manager_id);
    require_same_code(tx, t, project_id);
  }
  const changes: Record<string, SqlValue> = {};
  for (const [key, before, after] of [
    ['title', t.title, title],
    ['deadline', t.deadline, deadline],
    [
      'starting_branch',
      t.starting_branch,
      'starting_branch' in e ? normalizeDefaultBranch(e.starting_branch!) : t.starting_branch,
    ],
    ['project_id', t.project_id, project_id],
    ['without_memory', Number(t.without_memory), Number(e.without_memory ?? t.without_memory)],
  ] as const)
    if (before !== after) changes[key] = after;
  if ('recap' in e) {
    validate_recap(e.recap!);
    changes.recap = e.recap!;
    changes.recap_updated_at = e.recap!.trim() ? o.now : null;
    changes.recap_stage_changed = 0;
    changes.recap_requested_at = o.recap_requested ? o.now : null;
  }
  const edited = [
    ...Object.entries(e.field_values ?? {}).map(([field, body]) => ({ field, body, parts: false })),
    ...Object.entries(e.filed_texts ?? {}).map(([field, body]) => ({ field, body, parts: true })),
  ];
  if (edited.length) {
    let d = t;
    for (const change of edited) {
      const { field, parts } = change;
      const stored = t.field_values[field];
      const is_as_shown =
        stored !== undefined && e.replaced_field_values?.[field] === without_part_marks(id, stored);
      const decision = decisions.decide_edit_settled_field(d, {
        field,
        new_body: edit_filed_text(tx, t, change, e, o),
        replaced_body: parts || is_as_shown ? stored : e.replaced_field_values?.[field],
        worker_type_definition: t.workflow,
      });
      d = { ...d, field_values: decision.field_values, field_approvals: decision.field_approvals };
    }
    const row = _ticket_row(tx, id);
    changes.field_values = codec.replace_declared_values(
      row.field_values,
      d.field_values,
      field_ids(t),
    );
    changes.field_approvals = codec.replace_declared_approvals(
      row.field_approvals,
      d.field_approvals,
      field_ids(t),
    );
  }
  const edited_ticket = write_ticket_edit(
    tx,
    t,
    o.now,
    changes,
    manager_id,
    e,
    o.principal.kind === 'owner' ? undefined : reviewerLabel(o.principal),
  );
  if (e.add_stages) record_ticket_commands(tx, edited_ticket, o, t.workflow);
  return edited_ticket;
}
/** Whether this review still waits for this agent. */
export function holds_review(t: Ticket, reviewer: Principal): boolean {
  const { ticket_id, stage, agent } = reviewedStage(reviewer.id);
  return (
    t.id === ticket_id &&
    t.stage === stage &&
    t.pending_proposal !== null &&
    same_principal(t.ceiling_holder, agent)
  );
}
/** An agent that reviews acts on the one proposal that waits for it, and on nothing else. */
export function require_held_review(t: Ticket, reviewer: Principal): void {
  if (!holds_review(t, reviewer))
    throw new PlannerError(
      'agent_forbidden',
      'This review does not wait for you any more. Nothing changed. End your turn.',
      { ticket_id: t.id },
    );
}
/** The agent cannot review, so the Ticket's own supervisor takes the review with the reason. */
export function hand_over_review(
  tx: TransactionSql,
  id: string,
  o: { reviewer: Principal; reason: string; now: number },
): void {
  const t = load_ticket_for_write(tx, id);
  if (!holds_review(t, o.reviewer)) return;
  const { review_note, review_note_by } = t.workflow.stages[index(t.workflow, t.stage)]!;
  const kept = (review_note ?? '').split(/\r?\n/).filter((line) => line.trim());
  write_ticket_edit(
    tx,
    t,
    o.now,
    {},
    t.manager_id,
    {
      stage_reviewers: { [t.stage]: supervisor_with_id(t.manager_id) },
      review_note: [
        `${reviewerLabel(o.reviewer)} did not finish this review. ${o.reason}`,
        ...kept.map((line) => `From ${review_note_by ?? 'the User'}: ${line.trim()}`),
      ].join('\n'),
    },
    'Regular Staff',
  );
}
export function classify_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    manager_id: string;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  if (t.manager_id === o.manager_id) return t;
  return write_ticket_edit(
    tx,
    t,
    o.now,
    { project_id: project_after_move(tx, t, o.manager_id) },
    o.manager_id,
  );
}
export function unclassify_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    manager_id: string;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  manager_project(tx, o.manager_id);
  if (t.manager_id === CHIEF_ID) return t;
  if (t.manager_id !== o.manager_id)
    throw new PlannerError('validation', 'Ticket has a different Manager');
  return write_ticket_edit(tx, t, o.now, {}, CHIEF_ID);
}
export function ticket_run_choice(t: EmployeeLaunchConfiguration & { id: string }): RunChoice {
  if (t.employee_launch_model === null)
    throw new PlannerError('validation', 'this Ticket has no saved model', { ticket_id: t.id });
  return {
    backend_key: require_conversation_backend_key(t.employee_backend),
    model: t.employee_launch_model,
    account_id: t.employee_account_id,
    reasoning_effort: t.employee_launch_reasoning_effort,
  };
}
export function employee_launch_configuration(t: Ticket): EmployeeLaunchConfiguration {
  return {
    employee_backend: t.employee_backend,
    employee_launch_model: t.employee_launch_model,
    employee_launch_reasoning_effort: t.employee_launch_reasoning_effort,
    employee_account_id: t.employee_account_id,
  };
}
export function employee_configuration_editable(t: Ticket): boolean {
  return t.conversation_id === null && t.step_attempt?.state !== 'active';
}
export function write_employee_configuration(
  tx: TransactionSql,
  id: string,
  o: EmployeeLaunchConfiguration & {
    now: number;
  },
): Ticket {
  const backend = require_conversation_backend_key(o.employee_backend);
  const t = load_ticket_for_write(tx, id);
  require_usable_model(tx, backend, o.employee_launch_model!, t.machine_id, o.employee_account_id);
  const current = employee_launch_configuration(t),
    d = employee.normalize_employee_launch_configuration(current, o);
  if (equal(current, d)) return t;
  if (!employee_configuration_editable(t))
    throw new PlannerError(
      'already_running',
      'Worker configuration is frozen while a conversation or a Worker step holds it',
      { ticket_id: id },
    );
  tx.run(
    'UPDATE tickets SET employee_backend=?,employee_launch_model=?,employee_launch_reasoning_effort=?,employee_account_id=?,updated_at=? WHERE id=?',
    [
      d.employee_backend,
      d.employee_launch_model,
      d.employee_launch_reasoning_effort,
      d.employee_account_id,
      o.now,
      id,
    ],
  );
  return load_ticket_for_write(tx, id);
}
/** A conversation whose Worker still knows other stages than its Ticket has. */
export function read_known_stages(
  sql: ReadSql,
  conversation_id: string,
): { ticket: Ticket; known: StageDefinition[] } | null {
  const row = sql.get<{ ticket_id: string; known_stages: string }>(
    'SELECT c.ticket_id,c.known_stages FROM ticket_conversations c JOIN tickets t ON t.id=c.ticket_id AND t.conversation_id=c.conversation_id WHERE c.conversation_id=? AND c.known_stages IS NOT NULL',
    [conversation_id],
  );
  return row
    ? {
        ticket: load_ticket_for_write(sql, row.ticket_id),
        known: JSON.parse(row.known_stages) as StageDefinition[],
      }
    : null;
}
/** The Worker got these stages. The Ticket can have changed again since the text was made. */
export function record_told_stages(
  tx: TransactionSql,
  id: string,
  o: { conversation_id: string; told: string; now: number },
): void {
  const now_has = stages_for_worker(load_ticket_for_write(tx, id).workflow);
  tx.run('UPDATE ticket_conversations SET known_stages=? WHERE conversation_id=? AND ticket_id=?', [
    now_has === o.told ? null : o.told,
    o.conversation_id,
    id,
  ]);
}
/** The folder of this Ticket gets its stages as files, or its Worker gets them in a message. */
export function put_stages_in_files(
  tx: TransactionSql,
  id: string,
  o: { in_files: boolean; now: number },
): void {
  const { workflow } = load_ticket_for_write(tx, id);
  tx.run('DELETE FROM ticket_stage_files WHERE ticket_id=?', [id]);
  if (o.in_files)
    tx.run('INSERT INTO ticket_stage_files(ticket_id,stages) VALUES(?,?)', [
      id,
      stages_for_worker(workflow),
    ]);
}
export function write_ticket_conversation_start(
  tx: TransactionSql,
  id: string,
  o: {
    /** The stages in the guide that this conversation starts with. */
    told?: string;
    conversation_id: string;
    backend: string;
    model: string | null;
    reasoning_effort: string | null;
    now: number;
  },
): Ticket {
  load_ticket_for_write(tx, id);
  if (
    tx.run(
      'UPDATE tickets SET conversation_id=?,updated_at=? WHERE id=? AND conversation_id IS NULL',
      [o.conversation_id, o.now, id],
    ).changes
  )
    tx.run('INSERT INTO ticket_conversations (conversation_id,ticket_id) VALUES (?,?)', [
      o.conversation_id,
      id,
    ]);
  if (o.told !== undefined)
    record_told_stages(tx, id, { conversation_id: o.conversation_id, told: o.told, now: o.now });
  return load_ticket_for_write(tx, id);
}
export function remove_ticket_conversation_start(
  tx: TransactionSql,
  id: string,
  o: {
    conversation_id: string;
    now: number;
  },
): void {
  load_ticket_for_write(tx, id);
  tx.run('UPDATE tickets SET conversation_id=NULL,updated_at=? WHERE id=? AND conversation_id=?', [
    o.now,
    id,
    o.conversation_id,
  ]);
  tx.run('DELETE FROM ticket_conversations WHERE ticket_id=? AND conversation_id=?', [
    id,
    o.conversation_id,
  ]);
}
export function clear_ticket_conversation_link(
  tx: TransactionSql,
  id: string,
  o: {
    expected_conversation_id: string;
    now: number;
  },
): boolean {
  load_ticket_for_write(tx, id);
  const changed = !!tx.run(
    'UPDATE tickets SET conversation_id=NULL,updated_at=? WHERE id=? AND conversation_id=?',
    [o.now, id, o.expected_conversation_id],
  ).changes;
  return changed;
}
/**
 * Delivery proved that the old Worker stopped. The open attempt closes whatever its state, the
 * old conversation link goes, and a queued attempt opens for the mover to start. It carries the
 * notes that the agent may not have read.
 */
export function restart_worker_step(
  tx: TransactionSql,
  id: string,
  o: { killed_conversation_id: string | null; rerun_by_worker?: boolean; now: number },
): void {
  const ticket = load_ticket_for_write(tx, id);
  const decision = step_attempts.current_decision(tx, ticket);
  step_attempts.open_next_attempt(tx, id, o.now, { rerun_by_worker: o.rerun_by_worker });
  // An older schema could drop the attempt's note while keeping the decision. A restart is
  // explicit authority to recover the reason when the old delivery no longer has evidence.
  if (decision?.delivery === 'unknown')
    step_attempts.add_decision_note(tx, id, {
      operation_id: decision.operation_id,
      text: decision_messages.note_text(tx, ticket, {
        action: decision.decision === 'approve' ? 'approved' : 'sent back',
        field: decision.field,
        principal: decision.actor,
        message: decision.message,
        proposal_id: decision.proposal_id,
      }),
    });
  if (o.killed_conversation_id !== null)
    clear_ticket_conversation_link(tx, id, {
      expected_conversation_id: o.killed_conversation_id,
      now: o.now,
    });
}
/**
 * The `may_start_turn` hook that the server gives the conversation record: may this sender start
 * a turn in this conversation, and if not, why. It reads the door's turn rule for the Ticket that
 * owns the conversation. Regular Staff itself, such as an idle compaction, has no sender and is not the
 * owner. A conversation that a Ticket replaced takes no idle compaction and no native timer
 * turn. Read-only.
 */
export function may_start_turn(
  sql: ReadSql,
  conversation_id: string,
  sender: Principal | null,
  reason: 'message' | 'idle_compaction' | 'native_timer',
): string | null {
  const ticket = sql.get<{ id: string }>('SELECT id FROM tickets WHERE conversation_id=?', [
    conversation_id,
  ]);
  if (ticket === undefined)
    return reason !== 'message' &&
      sql.get('SELECT 1 FROM ticket_conversations WHERE conversation_id=?', [conversation_id]) !==
        undefined
      ? 'worker_conversation_replaced'
      : null;
  return ticket_turn_refusal(sql, ticket.id, sender);
}

function ticket_turn_refusal(
  sql: ReadSql,
  ticket_id: string,
  sender: Principal | null,
): turns.TurnRefusal | null {
  const ticket = sql.get<
    Pick<Stored, 'stage' | 'is_backlogged' | 'workflow_json' | 'pending_proposal'> & {
      is_archived: number;
    }
  >(
    `SELECT stage,is_backlogged,workflow_json,pending_proposal,${ticket_is_archived('t')} AS is_archived FROM tickets t WHERE id=?`,
    [ticket_id],
  );
  if (ticket === undefined) return null;
  const workflow = JSON.parse(ticket.workflow_json) as TicketWorkflowDefinition;
  return turns.may_start_turn(
    {
      awaits_worker_brief_review: admission.brief_from_another_ticket(
        codec.proposal_from_json(ticket.pending_proposal),
      ),
      is_terminal: !!workflow.stages?.find((stage) => stage.id === ticket.stage)?.is_terminal,
      is_archived: !!ticket.is_archived,
      is_backlogged: !!ticket.is_backlogged,
      is_blocked: blocks.is_blocked(sql, ticket_id),
    },
    sender !== null && isAbove(sql, sender, { kind: 'ticket', id: ticket_id }),
  );
}

/**
 * Refuse a message that the turn rule would drop, before home answers that it accepted it, so
 * the sender hears why. Delivery asks the rule again when the message leaves the queue.
 */
export function refuse_message_the_ticket_would_drop(
  sql: ReadSql,
  ticket_id: string,
  sender: Principal,
): void {
  const refusal = ticket_turn_refusal(sql, ticket_id, sender);
  if (refusal !== null)
    throw new PlannerError(
      'validation',
      `The message was not delivered: Ticket ${ticket_id} ${turns.TURN_REFUSAL_TEXT[refusal]}.`,
      { ticket_id, reason: refusal },
    );
}

export function write_ticket_last_chosen_configuration(
  tx: TransactionSql,
  id: string,
  o: {
    expected_conversation_id: string;
    model: string | null;
    reasoning_effort: string | null;
    now: number;
    employee_backend?: string | null;
    /** Absent keeps the saved account. */
    employee_account_id?: string | null;
  },
): boolean {
  load_ticket_for_write(tx, id);
  return !!tx.run(
    'UPDATE tickets SET employee_backend=COALESCE(?,employee_backend),employee_launch_model=?,employee_launch_reasoning_effort=?,employee_account_id=IIF(?,?,employee_account_id),updated_at=? WHERE id=? AND conversation_id=?',
    [
      o.employee_backend ?? null,
      o.model,
      o.reasoning_effort,
      Number(o.employee_account_id !== undefined),
      o.employee_account_id ?? null,
      o.now,
      id,
      o.expected_conversation_id,
    ],
  ).changes;
}
export function delete_ticket_records(
  tx: TransactionSql,
  id: string,
  o: {
    now: number;
  },
): TicketDeletion {
  const t = tx.get<{
    title: string;
    manager_id: string;
    conversation_id: string | null;
  }>('SELECT title,manager_id,conversation_id FROM tickets WHERE id=?', [id]);
  if (!t) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  require_sources_handed_off(tx, id);
  const rows = tx.all<{
    blocking_ticket_id: string;
    blocked_ticket_id: string;
  }>(
    'SELECT blocking_ticket_id,blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? OR blocked_ticket_id=? ORDER BY blocking_ticket_id,blocked_ticket_id',
    [id, id],
  );
  const linked = [
    ...new Set(
      rows.map((r) => (r.blocking_ticket_id === id ? r.blocked_ticket_id : r.blocking_ticket_id)),
    ),
  ].sort();
  for (const r of rows) {
    tx.run('DELETE FROM ticket_blocks WHERE blocking_ticket_id=? AND blocked_ticket_id=?', [
      r.blocking_ticket_id,
      r.blocked_ticket_id,
    ]);
    if (r.blocking_ticket_id === id) blocks.touch_blocked_ticket(tx, r.blocked_ticket_id, o.now);
  }
  capture_gate(tx, { ticket_id: id, active: false, now: o.now });
  remove_watches(tx, { kind: 'ticket', id });
  // A Worker that did not stop yet can do nothing more in Regular Staff.
  revoke_agents(tx, { kind: 'ticket', id, conversation_id: t.conversation_id }, o.now);
  for (const agent of review_agents(tx, id)) {
    revoke_agents(tx, agent, o.now);
    forget_review_agent(tx, agent.id);
  }
  end_messages_without_conversation(tx, { kind: 'ticket', id }, 'refused');
  tx.run('DELETE FROM tickets WHERE id=?', [id]);
  forget_notification_subject(tx, 'ticket', id);
  return {
    ticket_id: id,
    title: t.title,
    manager_ids: t.manager_id === CHIEF_ID ? [] : [t.manager_id],
    linked_ticket_ids: linked,
  };
}
export function delete_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    principal: Principal;
    now: number;
  },
): TicketDeletion {
  read_deletion_subject(tx, id);
  requireAbove(tx, o.principal, { kind: 'ticket', id });
  return delete_ticket_records(tx, id, o);
}
/** What a delete needs to know. It reads no stored structure, so a damaged Ticket can go too. */
export function read_deletion_subject(sql: ReadSql, id: string) {
  const row = sql.get<{
    title: string;
    manager_id: string;
    machine_id: string;
    conversation_id: string | null;
  }>('SELECT title,manager_id,machine_id,conversation_id FROM tickets WHERE id=?', [id]);
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  return row;
}
export function ticket_record_sha256(sql: ReadSql, id: string): string {
  const row = sql.get<Record<string, unknown>>(
    `SELECT ${TICKET_STORED_COLUMNS.map((c) => 'tickets.' + c).join(',')},tickets.integrity_error_reason FROM tickets WHERE id=?`,
    [id],
  );
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  return createHash('sha256')
    .update(
      compact(
        Object.fromEntries(
          Object.keys(row)
            .sort()
            .map((k) => [k, row[k]]),
        ),
      ),
    )
    .digest('hex');
}
/**
 * The Ticket moves to another machine. Its conversation link and any open attempt end there. A
 * failed destination setup can leave no checkout, so the last published work is kept then. The home's
 * files are the true ones until the new machine has them, so it takes none from there before that.
 */
export function move_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    machine_id: string;
    proof: {
      published_branch: string | null;
      published_revision: string | null;
      further?: Parameters<typeof write_published_repositories>[2];
    };
    now: number;
    note?: string;
  },
): void {
  const ticket = read_ticket(tx, id);
  // No Worker started since the last move, so nobody read its note.
  const unread = tx.get<{ move_note: string | null }>('SELECT move_note FROM tickets WHERE id=?', [
    id,
  ])!.move_note;
  const notes = [unread, o.note && unread?.includes(o.note) ? null : o.note].filter(Boolean);
  const published =
    o.proof.published_revision === null && ticket_published(tx, id).published_revision != null
      ? ticket_published(tx, id)
      : o.proof;
  tx.run(
    'UPDATE tickets SET machine_id=?,locale=?,conversation_id=NULL,published_branch=?,published_revision=?,files_await_machine=1,move_id=?,move_note=?,updated_at=? WHERE id=?',
    [
      o.machine_id,
      ticket_locale(tx, o.machine_id),
      published.published_branch,
      published.published_revision,
      randomUUID(),
      notes.join('\n\n') || null,
      o.now,
      id,
    ],
  );
  write_published_repositories(tx, id, o.proof.further ?? []);
  if (ticket.step_attempt !== null)
    step_attempts.release_for_move(tx, id, ticket.step_attempt.attempt_id, o.now);
}
/** After a move, until the new machine has the home's files: what its Worker must hear first. */
export function awaited_ticket_files(
  sql: ReadSql,
  id: string,
): { readonly move_id: string; readonly move_note: string | null } | null {
  return (
    sql.get<{ move_id: string; move_note: string | null }>(
      'SELECT move_id,move_note FROM tickets WHERE id=? AND files_await_machine=1',
      [id],
    ) ?? null
  );
}
export function record_files_arrived(tx: TransactionSql, id: string, _: { now: number }): void {
  tx.run('UPDATE tickets SET files_await_machine=0 WHERE id=?', [id]);
}
export function record_what_slowed(
  tx: TransactionSql,
  id: string,
  { list }: { now: number; list: readonly string[] },
): void {
  tx.run('UPDATE tickets SET slowed_down=? WHERE id=?', [
    list.length ? JSON.stringify(list) : null,
    id,
  ]);
}
/** The Ticket whose Worker talks in this conversation, while the note of its move is unread. */
export function unread_move_note_ticket(sql: ReadSql, conversation_id: string): string | null {
  return (
    sql.get<{ id: string }>(
      'SELECT id FROM tickets WHERE conversation_id=? AND move_note IS NOT NULL',
      [conversation_id],
    )?.id ?? null
  );
}
/** A Worker started on the new machine and took its first message, which had the note. */
export function record_move_note_read(tx: TransactionSql, id: string, _: { now: number }): void {
  tx.run('UPDATE tickets SET move_note=NULL WHERE id=?', [id]);
}
/** The Tickets whose stored locale does not match the machine with the home mark. */
export function tickets_with_old_home_label(sql: ReadSql): string[] {
  return sql
    .all<{ id: string }>(
      "SELECT id FROM tickets WHERE locale IS NOT CASE WHEN machine_id=? THEN 'vps' ELSE 'external' END ORDER BY id",
      [home_machine_id(sql)],
    )
    .map(({ id }) => id);
}
/** The Ticket stays on its machine. Only its label "on the home" follows the mark. */
export function relabel_ticket_after_home_move(
  tx: TransactionSql,
  id: string,
  _options: { now: number },
): void {
  tx.run(
    "UPDATE tickets SET locale=CASE WHEN machine_id=? THEN 'vps' ELSE 'external' END WHERE id=?",
    [home_machine_id(tx), id],
  );
}
function ticket_published(
  sql: ReadSql,
  id: string,
): { published_branch: string | null; published_revision: string | null } {
  return sql.get('SELECT published_branch,published_revision FROM tickets WHERE id=?', [id])!;
}
/**
 * Give Tickets of one Manager to another holder, because their Manager goes. A review that the
 * old Manager held goes to the new holder. The User's reviews stay with the User.
 */
export function hand_over_tickets(
  tx: TransactionSql,
  ticket_ids: readonly string[],
  o: { to: { kind: 'chief' | 'manager'; id: string }; now: number; principal: Principal },
): void {
  const manager_id = o.to.id;
  require_manager_takes_tickets(tx, manager_id);
  for (const id of ticket_ids) {
    const t = load_ticket_for_write(tx, id);
    write_ticket_edit(
      tx,
      t,
      o.now,
      { project_id: project_after_move(tx, t, manager_id) },
      manager_id,
      reviews_passed_on(t, t.manager_id, o.to),
    );
  }
}
function reviews_passed_on(t: Ticket, from: string, to: Principal): TicketEdit {
  const stage_reviewers: StageReviewers = {};
  for (const [stage, p] of Object.entries(t.stage_reviewers))
    if (p?.kind === 'manager' && p.id === from) stage_reviewers[stage] = to;
  return Object.keys(stage_reviewers).length ? { stage_reviewers } : {};
}
/**
 * The Manager is archived or restored, and its Tickets with it. The row of the Manager says so. An
 * archive takes the rights of every agent of these Tickets, and a review agent that lost its turn
 * gets its review again after a restore. A restore ends the wait of what the archive dropped.
 */
export function follow_manager_archive(
  tx: TransactionSql,
  manager_id: string,
  o: { archived: boolean; now: number },
): void {
  if (!o.archived) end_wait(tx, { kind: 'manager', id: manager_id });
  for (const { id, conversation_id } of tx.all<{ id: string; conversation_id: string | null }>(
    'SELECT id,conversation_id FROM tickets WHERE manager_id=? ORDER BY id',
    [manager_id],
  )) {
    const ticket = { kind: 'ticket' as const, id };
    if (!o.archived) {
      end_wait(tx, ticket);
      continue;
    }
    revoke_agents(tx, { ...ticket, conversation_id }, o.now);
    // A restart or a move that still waits for its stop finds a newer lifecycle and writes nothing.
    finish_recipient_lifecycle(tx, ticket, begin_recipient_lifecycle(tx, ticket));
    if (conversation_id !== null) keep_waiting_messages(tx, conversation_id, ticket);
    for (const agent of review_agents(tx, id)) {
      revoke_agents(tx, agent, o.now);
      review_again(tx, agent);
    }
  }
}
/** Tickets of another holder that still name this Manager as a Reviewer, in old data. */
export function tickets_reviewed_from_outside(sql: ReadSql, manager_id: string): string[] {
  // The stored text of a damaged Ticket may not parse, so this looks for the quoted ID. The index
  // holds every column that this reads. Without the name, SQLite reads each Ticket with its long texts.
  const named = JSON.stringify(manager_id);
  return sql
    .all<{ id: string }>(
      'SELECT id FROM tickets INDEXED BY idx_tickets_reviewers WHERE manager_id IS NOT ? AND (instr(stage_reviewers,?) OR instr(ceiling_holder,?)) ORDER BY id',
      [manager_id, named, named],
    )
    .map((row) => row.id);
}
/** Their own supervisor takes those reviews, because the Manager goes. */
export function return_reviews_to_supervisor(
  tx: TransactionSql,
  ticket_ids: readonly string[],
  o: { from: string; now: number; principal: Principal },
): void {
  for (const id of ticket_ids) {
    const t = load_ticket_for_write(tx, id);
    const edit = reviews_passed_on(t, o.from, supervisor_with_id(t.manager_id));
    write_ticket_edit(tx, t, o.now, {}, t.manager_id, edit);
  }
}
/** The Tickets that wait with the old project of their Manager take its new one. */
export function follow_manager_project(
  tx: TransactionSql,
  manager_id: string,
  o: { from: string | null; to: string; now: number },
): void {
  const followers = tx.all<{ id: string }>(
    `SELECT id FROM tickets WHERE manager_id=? AND project_id IS ? AND ${NEVER_STARTED}`,
    [manager_id, o.from],
  );
  for (const { id } of followers) {
    tx.run('UPDATE tickets SET project_id=?,updated_at=? WHERE id=?', [o.to, o.now, id]);
    take_project_repositories(tx, id, o.to, o.now);
  }
}
export function start_queued_step(
  tx: TransactionSql,
  id: string,
  o: {
    now: number;
    readiness_check: (
      sql: ReadSql,
      ticket: Ticket,
      options: {
        worker_type_definition: TicketWorkflowDefinition;
      },
    ) => boolean;
  },
): { ticket: Ticket; attempt_id: number; opener_message_id: string } | null {
  const t = load_ticket_for_write(tx, id);
  if (!o.readiness_check(tx, t, { worker_type_definition: t.workflow })) return null;
  if (t.workflow.stages[index(t.workflow, t.stage)]!.ownership_mode === null)
    throw new PlannerError('validation', 'a terminal stage has no worker step to start', {
      ticket_id: id,
      stage: t.stage,
    });
  const started = step_attempts.start_queued_attempt(tx, id, o.now);
  if (started === null) return null;
  return { ticket: load_ticket_for_write(tx, id), ...started };
}
const structural: Record<string, string> = {
  'unknown worker type': 'PlannerError: unknown worker type (worker_type)',
  'stage outside the linear order': 'PlannerError: stage outside the linear order (stage)',
  "ceiling outside the type's range": "PlannerError: ceiling outside the type's range (ceiling)",
  'ceiling holder does not exist': 'PlannerError: ceiling holder does not exist (ceiling_holder)',
  'a Ticket cannot hold its own ceiling':
    'PlannerError: a Ticket cannot hold its own ceiling (ceiling_holder)',
  'corrupt ticket field state': 'PlannerError: corrupt ticket field state (fields or proposal)',
};
export class TicketIntegrityAuditFailure extends Error {
  readonly ticket_id: string;
  constructor(ticket_id: string, cause: unknown) {
    super(`ticket integrity audit failed: id=${ticket_id} reason=${String(cause)}`, { cause });
    this.ticket_id = ticket_id;
  }
}
export function audit_ticket_registry_integrity(sql: ReadSql): void {
  const batch = load_ticket_audit_batch(sql);
  for (const row of batch.rows)
    try {
      if (row.integrity_error_reason)
        throw new StoredTicketIntegrityError(row.id, row.integrity_error_reason);
      checked_ticket(sql, ticket_from_row(sql, row, batch), false, batch.ordinary_manager_ids);
    } catch (error) {
      throw new TicketIntegrityAuditFailure(row.id, error);
    }
}
export function changed_integrity_errors(
  sql: ReadSql,
): { ticket_id: string; reason: string | null }[] {
  const changed: { ticket_id: string; reason: string | null }[] = [];
  const batch = load_ticket_audit_batch(sql);
  // One read of every row. A read for each Ticket took most of the time of this check.
  for (const row of batch.rows) {
    let reason: string | null = null;
    try {
      // The backend is a launch choice, not structure: a launch refuses one this build lacks.
      checked_ticket(sql, ticket_from_row(sql, row, batch), true, batch.ordinary_manager_ids);
    } catch (error) {
      reason =
        error instanceof PlannerError
          ? (structural[error.message] ?? 'PlannerError: invalid stored Ticket structure')
          : error instanceof SyntaxError
            ? 'JSONDecodeError: malformed stored JSON'
            : error instanceof TypeError
              ? 'TypeError: invalid stored Ticket member type'
              : 'ValueError: invalid stored Ticket member value';
    }
    if (row.integrity_error_reason !== reason) changed.push({ ticket_id: row.id, reason });
  }
  return changed;
}
export function record_integrity_error(
  tx: TransactionSql,
  id: string,
  o: { reason: string | null; now: number },
): void {
  tx.run('UPDATE tickets SET integrity_error_reason=? WHERE id=?', [o.reason, id]);
}
