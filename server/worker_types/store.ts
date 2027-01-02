import { require_non_worker_backend } from '../conversation/contracts.ts';
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import { is_record as record } from '../core/records.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  AfterFail,
  CommandStageDeclaration,
  FieldDefinition,
  StageDefinition,
  WorkerProfile,
  WorkerTypeDefinition,
  TicketWorkflowDefinition,
} from './contracts.ts';
import { MAX_COMMAND_TIME_LIMIT_SECONDS } from './contracts.ts';
import { MAX_NAME_LENGTH as MAX_CREDENTIAL_NAME_LENGTH } from '../connections/keys/index.ts';
import { agentReviewerChoice, isStageReviewerSetting } from '../shared/agentReviewer.ts';
import { validate_definition, workflow_manifest } from './registry.ts';
import { review_questions, require_review_stage } from '../tickets/logic/review_questions.ts';
import { problem_lines } from '../tickets/logic/proposal_parts/filing.ts';
import {
  read_stage_settings,
  type StageSettings,
} from '../tickets/logic/proposal_parts/settings.ts';
import {
  follows_an_edit_of_the_user,
  keep_versions,
  last_version_of,
  with_versions,
  type GuidanceChange,
} from './versions.ts';
import { remove_starting_files_of_type } from '../starting_files/data.ts';
import { validate_workflow } from '../tickets/logic/rules/workflow.ts';

const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
function exact(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!record(value)) return fail(`${what} must be an object`, { allowed: keys });
  const missing = keys.filter((key) => !(key in value));
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (missing.length || unknown.length)
    return fail(`${what} has missing or unknown keys`, { missing, unknown, allowed: keys });
  return value;
}
function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value || value !== value.trim())
    return fail(`${what} must be non-empty text without surrounding whitespace`, {
      value: JSON.stringify(value) ?? String(value),
    });
  return value;
}
function command_declaration(raw: unknown, stage_id: unknown): CommandStageDeclaration {
  const p = exact(
    raw,
    ['text', 'time_limit_seconds', 'secret_names', 'safe_to_rerun'],
    'command stage declaration',
  );
  const command_text = text(p.text, 'command text');
  const limit = p.time_limit_seconds;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_COMMAND_TIME_LIMIT_SECONDS
  )
    return fail(
      `command time_limit_seconds must be a whole number from 1 to ${MAX_COMMAND_TIME_LIMIT_SECONDS}`,
      { stage: stage_id },
    );
  if (!Array.isArray(p.secret_names)) return fail('command secret_names must be a list');
  const secret_names = p.secret_names.map((name) => text(name, 'command secret name'));
  if (secret_names.some((name) => name.length > MAX_CREDENTIAL_NAME_LENGTH))
    return fail(`a command secret name must be at most ${MAX_CREDENTIAL_NAME_LENGTH} characters`);
  if (new Set(secret_names).size !== secret_names.length)
    return fail('command secret names repeat', { stage: stage_id });
  if (typeof p.safe_to_rerun !== 'boolean')
    return fail('command safe_to_rerun must be a boolean', { stage: stage_id });
  return {
    text: command_text,
    time_limit_seconds: limit,
    secret_names,
    safe_to_rerun: p.safe_to_rerun,
  };
}
/** The id that a stage gets from its label. */
export const named_id = (label: unknown) =>
  'needs_' +
  String(label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
/** An author can give a label and instructions only. A saved list has every key. */
function after_fail_stages(raw: unknown, stage_id: unknown): AfterFail {
  if (raw === 'repair') return raw;
  if (!Array.isArray(raw) || !raw.length)
    return fail('after_fail must be "repair" or a list of stages', { stage: stage_id });
  return raw.map((given) => {
    if (!record(given)) return fail('after_fail: a stage must be an object', { stage: stage_id });
    if ('after_fail' in given)
      return fail('after_fail: its stages cannot have an after_fail', { stage: stage_id });
    const id = given.id ?? named_id(given.label);
    const added = stage({
      gating_field: String(id).replace(/^needs_/, ''),
      is_terminal: false,
      ownership_mode: 'worker',
      ...given,
      id,
    });
    if (added.is_terminal || !added.gating_field || !added.ownership_mode)
      return fail('after_fail: each stage needs an owner and a result', { stage: added.id });
    return added;
  });
}
function stage(raw: unknown): StageDefinition {
  const command_stage = record(raw) && raw.ownership_mode === 'command';
  const payload = exact(
    record(raw) ? { instructions: '', review_questions: [], ...raw } : raw,
    [
      'id',
      'label',
      'gating_field',
      'is_terminal',
      'ownership_mode',
      'instructions',
      'review_questions',
      ...(command_stage ? ['command'] : []),
      ...(command_stage && 'after_fail' in raw ? ['after_fail'] : []),
      ...['reviewer', 'learned', 'version'].filter((key) => record(raw) && key in raw),
    ],
    'stage',
  );
  if (typeof payload.instructions !== 'string') return fail('stage instructions must be text');
  const { learned, version } = payload;
  if (learned !== undefined && typeof learned !== 'string')
    return fail('stage learned must be text');
  if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version)))
    return fail('stage version must be a whole number');
  const gating_field =
    payload.gating_field === null ? null : text(payload.gating_field, 'stage gating field');
  if (typeof payload.is_terminal !== 'boolean')
    return fail('stage is_terminal must be a boolean', { stage: payload.id });
  const questions = review_questions(payload.review_questions);
  if (questions.length) require_review_stage(payload.is_terminal);
  const reviewer = payload.reviewer;
  if (reviewer !== undefined && (payload.is_terminal || !isStageReviewerSetting(reviewer)))
    return fail(
      'stage reviewer must be none, owner, supervisor or an agent as BACKEND/MODEL/REASONING, on a stage before Done',
      { stage: payload.id, reviewer: JSON.stringify(reviewer) ?? String(reviewer) },
    );
  const ownership = payload.ownership_mode;
  if (ownership !== null && ownership !== 'worker' && ownership !== 'user' && !command_stage)
    return fail('stage ownership_mode must be worker, user, command, or null', {
      ownership_mode: JSON.stringify(ownership) ?? String(ownership),
    });
  return {
    id: text(payload.id, 'stage id'),
    label: text(payload.label, 'stage label'),
    gating_field,
    is_terminal: payload.is_terminal,
    ownership_mode: ownership as StageDefinition['ownership_mode'],
    instructions: payload.instructions,
    ...(learned ? { learned } : {}),
    ...(version === undefined ? {} : { version }),
    ...(command_stage ? { command: command_declaration(payload.command, payload.id) } : {}),
    ...(payload.after_fail === undefined
      ? {}
      : { after_fail: after_fail_stages(payload.after_fail, payload.id) }),
    ...(questions.length ? { review_questions: questions } : {}),
    ...(reviewer === undefined ? {} : { reviewer }),
  };
}
/** One refusal names every mistake in the structure and the design. */
export function check_stage_settings(
  { id, label }: Pick<StageDefinition, 'id' | 'label'>,
  raw: { readonly structure?: unknown; readonly design?: unknown },
): StageSettings {
  const { settings, problems } = read_stage_settings(raw);
  if (problems.length)
    fail(`The stage "${label}" is not right yet:\n${problem_lines(problems)}\nNothing was saved.`, {
      stage: id,
    });
  return settings;
}
/** A stage from an author, who can give it a structure and a design. */
export function stage_from_author(raw: unknown): StageDefinition {
  if (!record(raw)) return stage(raw);
  const { structure, design, ...rest } = raw;
  const parsed = stage(rest);
  const repairs = parsed.after_fail && parsed.after_fail !== 'repair' ? parsed.after_fail : [];
  for (const { reviewer } of [parsed, ...repairs]) {
    const agent = reviewer && agentReviewerChoice(reviewer);
    if (agent) {
      require_non_worker_backend(agent.backend_key);
      if (!agent.account_id) fail('Choose an account for the agent Reviewer.');
    }
  }
  if (structure === undefined && design === undefined) return parsed;
  if (parsed.gating_field === null)
    return fail(`"${parsed.label}" has no proposal, so it cannot have a structure.`);
  const settings = check_stage_settings(parsed, { structure, design });
  return {
    ...parsed,
    ...(settings.structure && { structure: settings.structure }),
    ...(settings.design && { design: settings.design }),
  };
}
/**
 * A saved stage. New input cannot set the note of a review or the first round. The structure and
 * the design passed their check when they were saved.
 */
function saved_stage(raw: unknown): StageDefinition {
  if (!record(raw)) return stage(raw);
  const { review_note, review_note_by, repeats, structure, design, ...rest } = raw;
  if (structure !== undefined && !Array.isArray(structure))
    return fail('stage structure must be a list of parts', { stage: rest.id });
  if (design !== undefined && !record(design))
    return fail('stage design must be an object', { stage: rest.id });
  // Homes that ran the code of `staging` can hold an email part. No release has it, so this
  // stage takes one text again, and the Ticket has the readable email as its text.
  const has_email = structure?.some((part) => record(part) && part.kind === 'draft');
  return {
    ...stage(rest),
    ...(review_note === undefined ? {} : { review_note: text(review_note, 'review note') }),
    ...(review_note_by === undefined
      ? {}
      : { review_note_by: text(review_note_by, 'review note author') }),
    ...(repeats === undefined ? {} : { repeats: text(repeats, 'first round') }),
    ...(structure === undefined || has_email ? {} : { structure }),
    ...(design === undefined ? {} : { design }),
  };
}
function field(raw: unknown): FieldDefinition {
  const p = exact(raw, ['id', 'label'], 'field');
  return { id: text(p.id, 'field id'), label: text(p.label, 'field label') };
}
function profile(raw: unknown): WorkerProfile {
  const p = exact(
    raw,
    [
      'specialist_skill',
      'default_model',
      'default_reasoning_effort',
      'toolset_profile',
      'default_backend',
      ...(record(raw) && 'default_account_id' in raw ? ['default_account_id'] : []),
    ],
    'worker profile',
  );
  const reasoning =
    p.default_reasoning_effort === null
      ? null
      : text(p.default_reasoning_effort, 'reasoning effort');
  return {
    specialist_skill: text(p.specialist_skill, 'specialist skill'),
    default_model: p.default_model === '' ? '' : text(p.default_model, 'default model'),
    default_reasoning_effort: reasoning,
    toolset_profile: text(p.toolset_profile, 'toolset profile'),
    ...(p.default_account_id === undefined
      ? {}
      : { default_account_id: text(p.default_account_id, 'account') }),
    default_backend: text(p.default_backend, 'default backend'),
  };
}
export function definition_to_json(definition: WorkerTypeDefinition): string {
  return JSON.stringify({
    worker_type: definition.worker_type,
    label: definition.label,
    guidance: definition.guidance,
    stages: definition.stages.map((s) => ({
      id: s.id,
      label: s.label,
      gating_field: s.gating_field,
      is_terminal: s.is_terminal,
      ownership_mode: s.ownership_mode,
      instructions: s.instructions,
      learned: s.learned,
      version: s.version,
      ...(s.command ? { command: s.command } : {}),
      after_fail: s.after_fail,
      review_questions: s.review_questions,
      reviewer: s.reviewer,
      structure: s.structure,
      design: s.design,
    })),
    fields: definition.fields.map((f) => ({ id: f.id, label: f.label })),
    profile: {
      specialist_skill: definition.worker_profile.specialist_skill,
      default_model: definition.worker_profile.default_model,
      default_reasoning_effort: definition.worker_profile.default_reasoning_effort,
      toolset_profile: definition.worker_profile.toolset_profile,
      default_backend: definition.worker_profile.default_backend,
      default_account_id: definition.worker_profile.default_account_id,
    },
  });
}
export function definition_from_json(raw: string, saved = true): WorkerTypeDefinition {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return fail('stored worker type is not valid JSON');
  }
  const p = exact(
    record(decoded) ? { guidance: '', ...decoded } : decoded,
    ['worker_type', 'label', 'stages', 'fields', 'profile', 'guidance'],
    'record',
  );
  if (typeof p.guidance !== 'string') return fail('workflow guidance must be text');
  if (!Array.isArray(p.stages) || !Array.isArray(p.fields))
    return fail('stored worker type has malformed stages or fields');
  return {
    worker_type: text(p.worker_type, 'worker type id'),
    label: text(p.label, 'label'),
    stages: p.stages.map((s) => (saved ? saved_stage(s) : stage_from_author(s))),
    fields: p.fields.map(field),
    worker_profile: profile(p.profile),
    guidance: p.guidance,
  };
}
export function worker_types_table_exists(sql: ReadSql): boolean {
  return (
    sql.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'worker_types'") !==
    undefined
  );
}
export function read_definitions(sql: ReadSql): WorkerTypeDefinition[] {
  return sql
    .all<{ definition_json: string }>(
      'SELECT definition_json FROM worker_types ORDER BY position, worker_type',
    )
    .map((row) => definition_from_json(row.definition_json));
}
export function find_definition(sql: ReadSql, worker_type: string): WorkerTypeDefinition | null {
  const row = sql.get<{ definition_json: string }>(
    'SELECT definition_json FROM worker_types WHERE worker_type = ?',
    [worker_type],
  );
  return row ? definition_from_json(row.definition_json) : null;
}
export function read_definition(sql: ReadSql, worker_type: string): WorkerTypeDefinition {
  const definition = find_definition(sql, worker_type);
  if (!definition) throw new PlannerError('not_found', 'unknown worker type', { worker_type });
  return definition;
}
export function write_definition(
  tx: TransactionSql,
  submitted: WorkerTypeDefinition,
  now: number,
  change?: GuidanceChange,
): void {
  const { worker_type } = submitted;
  const stored = find_definition(tx, worker_type);
  const definition = with_versions(
    stored,
    submitted,
    follows_an_edit_of_the_user(tx, worker_type, change, now),
    last_version_of(tx, worker_type),
  );
  validate_definition(
    definition,
    'new',
    new Set(
      tx
        .all<{ skill_name: string }>('SELECT skill_name FROM managed_skills ORDER BY skill_name')
        .map((r) => r.skill_name),
    ),
  );
  const stored_at = tx.get<{ updated_at: number }>(
    'SELECT updated_at FROM worker_types WHERE worker_type=?',
    [worker_type],
  )?.updated_at;
  const position = tx.get<{ next: number }>(
    'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM worker_types',
  )!.next;
  tx.run(
    'INSERT INTO worker_types (worker_type, position, definition_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(worker_type) DO UPDATE SET definition_json = excluded.definition_json, updated_at = excluded.updated_at',
    [worker_type, position, definition_to_json(definition), now],
  );
  if (stored !== null) keep_versions(tx, stored, definition, stored_at!, now, change);
}
export function delete_definition(tx: TransactionSql, worker_type: string): void {
  read_definition(tx, worker_type);
  tx.run('DELETE FROM worker_types WHERE worker_type = ?', [worker_type]);
  remove_starting_files_of_type(tx, worker_type);
}
export function workflow_from_preset(definition: WorkerTypeDefinition): TicketWorkflowDefinition {
  return {
    label: definition.label,
    stages: definition.stages,
    fields: definition.fields,
    guidance: definition.guidance,
    specialist_skill: definition.worker_profile.specialist_skill,
  };
}
export function workflow_to_json(definition: TicketWorkflowDefinition): string {
  return JSON.stringify({
    label: definition.label,
    guidance: definition.guidance,
    stages: definition.stages,
    fields: definition.fields,
    specialist_skill: definition.specialist_skill,
  });
}
function workflow_from_dict(
  raw: unknown,
  saved: boolean,
  worker_type: string | null = null,
  profile: string | null = null,
): TicketWorkflowDefinition {
  const derived = [
    'worker_type',
    'advance',
    'ceiling_range',
    'default_ceiling',
    'worker_profile_id',
  ];
  const input =
    !saved && record(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([key]) => !derived.includes(key)))
      : raw;
  if (!saved && record(raw)) {
    const allowed = ['label', 'guidance', 'stages', 'fields', ...derived];
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    const missing = ['label', 'guidance', 'stages', 'fields'].filter((key) => !(key in raw));
    if (missing.length || unknown.length)
      fail('Ticket workflow has missing or unknown keys', { missing, unknown, allowed });
  }
  const p = exact(
    input,
    ['label', 'guidance', 'stages', 'fields', ...(saved ? ['specialist_skill'] : [])],
    'Ticket workflow',
  );
  if (typeof p.guidance !== 'string') return fail('workflow guidance must be text');
  if (!Array.isArray(p.stages) || !Array.isArray(p.fields))
    return fail('workflow stages and fields must be arrays');
  const specialist_skill =
    p.specialist_skill == null ? null : text(p.specialist_skill, 'specialist skill');
  if (saved && p.stages.some((s) => !record(s) || !('instructions' in s)))
    return fail('saved workflow stage lacks instructions');
  const result = {
    label: text(p.label, 'workflow label'),
    guidance: p.guidance,
    stages: p.stages.map((s) => (saved ? saved_stage(s) : stage_from_author(s))),
    fields: p.fields.map(field),
    specialist_skill,
  };
  validate_workflow(result, saved ? 'saved' : 'new');
  if (!saved) {
    const manifest = workflow_manifest(result, worker_type, profile);
    if (record(raw))
      for (const key of derived) {
        if (key === 'worker_profile_id' && raw[key] === null) continue;
        if (key in raw && !isDeepStrictEqual(raw[key], manifest[key as keyof typeof manifest]))
          fail(`workflow ${key} does not match the created workflow`, {
            expected: manifest[key as keyof typeof manifest],
            found: raw[key],
          });
      }
  }
  return result;
}
export function custom_workflow_from_dict(
  raw: unknown,
  worker_type: string | null = null,
  profile: string | null = null,
): TicketWorkflowDefinition {
  return workflow_from_dict(raw, false, worker_type, profile);
}
export function workflow_from_json(raw: string): TicketWorkflowDefinition {
  let p: unknown;
  try {
    p = JSON.parse(raw);
  } catch {
    return fail('saved Ticket workflow is not valid JSON');
  }
  return workflow_from_dict(p, true);
}
export function workflow_from_row(row: { workflow_json: string }): TicketWorkflowDefinition {
  return workflow_from_json(row.workflow_json);
}
