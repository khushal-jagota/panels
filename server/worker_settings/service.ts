import { isDeepStrictEqual } from 'node:util';
import { read_supervisor, update_supervisor } from '../managers/data.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { is_new_skill_name } from '../skills/new_name.ts';
import { validate_recap } from '../tickets/logic/recap.ts';
import { require_usable_model } from '../conversation/backend_state.ts';
import {
  require_conversation_backend_key,
  require_non_worker_backend,
} from '../conversation/contracts.ts';
import { list_accounts } from '../agent_accounts/index.ts';
import { account_choice, require_account, with_saved_account } from '../agent_accounts/choice.ts';
import { record_commands, workflow_commands } from '../command_approvals/data.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { check_edited_from } from '../core/stale_save.ts';
import { home_machine_id } from '../machines/home.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { AccountLaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import { validate_launch_defaults } from './logic/launch_defaults.ts';
import { add_chief_conversation_signals } from './signals.ts';
export { validate_launch_defaults } from './logic/launch_defaults.ts';
import {
  change_launch_defaults,
  launch_defaults,
  resolve_preset_save,
} from './logic/preset_save.ts';
import type { StageDefinition, WorkerTypeDefinition } from '../worker_types/contracts.ts';
import type { WorkerTypeRegistry } from '../worker_types/registry.ts';
import {
  configured_worker_type_registry,
  load_worker_runtime_definitions,
} from '../worker_types/configuration.ts';
import {
  read_definition,
  write_definition,
  delete_definition,
  find_definition,
  read_definitions,
} from '../worker_types/store.ts';
import {
  read_type_learning,
  set_lock,
  text_of,
  write_advice,
  write_waiting_guidance,
  type GuidanceChange,
} from '../worker_types/versions.ts';
import { needs_a_yes, type WaitingGuidance, type WorkerTypeLearning } from '../shared/workflow.ts';
import { apply } from '../tickets/core/apply.ts';
import { keep_stage_designs } from '../worker_types/stage_designs.ts';
import { render_workflow_guide } from '../worker_types/guidance.ts';
import {
  read_skill,
  save_skill,
  normalize_skill_patch,
  parse_skill,
  publish_skill,
  with_skill_publication_lock,
} from '../skills/service.ts';
import {
  has_skill,
  read_skill_source,
  read_skill_source_rows,
  write_skill_source,
} from '../skills/data.ts';
import { render_skill_from_existing_frontmatter, render_new_skill } from '../skills/logic.ts';
import type {
  ManagedChiefSettings,
  ManagedWorkerLaunchDefaults,
  ManagedWorkerSettings,
  WorkerManagementSummary,
  WorkerManagementDetail,
} from './contracts.ts';
export const CHIEF_SKILL_NAME = 'panels-chief-of-staff';
export const MAX_LEARNED_QUESTIONS = 5;
const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
export function worker_account(sql: ReadSql, program: string, named?: string | null): string {
  const available = list_accounts(sql, program);
  if (!named && available.length > 1) fail('Choose an account for this Worker type.');
  const id = named ?? available[0]?.account_id ?? program;
  require_account(sql, program, id);
  return id;
}
export function resolve_launch_defaults(sql: ReadSql, raw: unknown): ManagedWorkerLaunchDefaults {
  const defaults = validate_launch_defaults(raw);
  defaults.employee_account_id = worker_account(
    sql,
    defaults.employee_backend,
    defaults.employee_account_id,
  );
  require_usable_model(
    sql,
    require_conversation_backend_key(defaults.employee_backend),
    defaults.employee_launch_model,
    home_machine_id(sql),
    defaults.employee_account_id,
  );
  return defaults;
}
export function read_worker_settings(
  sql: ReadSql,
  registry: WorkerTypeRegistry,
  worker_type: string,
): ManagedWorkerSettings {
  const definition = registry.require(worker_type);
  return {
    worker_type,
    specialist_skill: read_skill(sql, definition.worker_profile.specialist_skill),
    launch_defaults: launch_defaults(definition.worker_profile),
  };
}
export function read_worker_management_index(
  registry: WorkerTypeRegistry,
): WorkerManagementSummary[] {
  return registry.supported_worker_types().map((worker_type) => {
    const definition = registry.require(worker_type);
    return {
      worker_type,
      label: definition.label,
      specialist_skill_name: definition.worker_profile.specialist_skill,
      launch_defaults: launch_defaults(definition.worker_profile),
    };
  });
}
export function read_worker_management_detail(
  sql: ReadSql,
  registry: WorkerTypeRegistry,
  worker_type: string,
): WorkerManagementDetail {
  return {
    manifest: registry.manifest(worker_type),
    settings: read_worker_settings(sql, registry, worker_type),
  };
}
export function update_worker_launch_defaults(
  database: Database,
  worker_type: string,
  payload: Record<string, unknown>,
  now: number,
): ManagedWorkerSettings {
  const { edited_from, ...next } = payload;
  database.write((tx) => {
    const stored = read_definition(tx, worker_type);
    const defaults = resolve_launch_defaults(tx, next);
    write_definition(
      tx,
      change_launch_defaults(
        stored,
        with_saved_account(edited_from, {
          employee_backend: stored.worker_profile.default_backend,
          employee_account_id: stored.worker_profile.default_account_id ?? null,
        }),
        defaults,
      ),
      now,
    );
  });
  database.read(load_worker_runtime_definitions);
  return database.read((sql) =>
    read_worker_settings(sql, configured_worker_type_registry(), worker_type),
  );
}
export function read_worker_roster(sql: ReadSql) {
  return {
    workers: read_worker_management_index(configured_worker_type_registry()),
    chief_of_staff: add_chief_conversation_signals(sql, read_chief_settings(sql)),
  };
}
export function read_chief_settings(sql: ReadSql): ManagedChiefSettings {
  const row = read_supervisor(sql, CHIEF_ID);
  return {
    employee_id: CHIEF_ID,
    label: row.title,
    recap: row.recap,
    recap_updated_at: row.recap_updated_at,
    recap_requested_at: row.recap_requested_at,
    machine_id: agent_machine_id(sql, { kind: 'chief' }),
    skill: read_skill(sql, CHIEF_SKILL_NAME),
    launch_defaults: { ...row.manager_launch_configuration },
  };
}
export function update_chief_recap(
  database: Database,
  payload: unknown,
  now: number,
): ManagedChiefSettings {
  return database.write((tx) => update_chief_recap_in_transaction(tx, payload, { now }));
}
export function update_chief_recap_in_transaction(
  tx: TransactionSql,
  payload: unknown,
  options: { now: number; recap_requested?: boolean },
): ManagedChiefSettings {
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    Object.keys(payload).join(',') !== 'recap' ||
    typeof (payload as Record<string, unknown>).recap !== 'string'
  )
    fail('The Boss recap requires exactly one string recap');
  const recap = (payload as { recap: string }).recap;
  update_supervisor(tx, CHIEF_ID, { ...options, edits: { recap } });
  return read_chief_settings(tx);
}
export function resolve_chief_launch_defaults(
  sql: ReadSql,
  raw: Record<string, unknown>,
): AccountLaunchConfiguration {
  const { employee_account_id: named, ...rest } = raw;
  const defaults = validate_launch_defaults(rest);
  require_non_worker_backend(defaults.employee_backend);
  const saved = read_chief_settings(sql).launch_defaults;
  const machine_id = agent_machine_id(sql, { kind: 'chief' });
  const employee_account_id = account_choice(
    sql,
    named,
    defaults.employee_backend,
    saved,
    machine_id,
  );
  require_usable_model(
    sql,
    require_conversation_backend_key(defaults.employee_backend),
    defaults.employee_launch_model,
    machine_id,
    employee_account_id,
  );
  return { ...defaults, employee_account_id };
}
export function update_chief_launch_defaults(
  database: Database,
  payload: Record<string, unknown>,
  edited_from?: unknown,
): ManagedChiefSettings {
  return database.write((tx) => {
    const d = resolve_chief_launch_defaults(tx, payload);
    const saved = read_chief_settings(tx).launch_defaults;
    check_edited_from(with_saved_account(edited_from, saved), saved, d, 'model choice');
    write_chief_launch_defaults(tx, d);
    return read_chief_settings(tx);
  });
}
export function write_chief_launch_defaults(
  tx: TransactionSql,
  defaults: AccountLaunchConfiguration,
): void {
  require_non_worker_backend(defaults.employee_backend);
  tx.run(
    'UPDATE managers SET manager_backend=?,manager_model=?,manager_reasoning_effort=?,manager_account_id=? WHERE id=?',
    [
      defaults.employee_backend,
      defaults.employee_launch_model,
      defaults.employee_launch_reasoning_effort,
      defaults.employee_account_id,
      CHIEF_ID,
    ],
  );
}
interface SaveOptions {
  readonly now: number;
  readonly database_parent: string;
}
export function save_worker_type_definition(
  database: Database,
  submitted: WorkerTypeDefinition,
  skill: Record<string, unknown> | null,
  options: SaveOptions & {
    /** Who writes the commands. Null when this save leaves them as they are. */
    readonly author: Principal | null;
    readonly change?: GuidanceChange;
  },
  edited_from: WorkerTypeDefinition | null = null,
  /** What must be saved together with the Worker type, or not at all. */
  with_save: (tx: TransactionSql) => void = () => {},
): WorkerTypeDefinition {
  return with_skill_publication_lock(options.database_parent, (root) => {
    const { definition, text } = database.write((tx) => {
      const stored = find_definition(tx, submitted.worker_type);
      const resolved = resolve_preset_save(
        stored,
        edited_from,
        // The stored record names each design, so a repeat must name it too.
        keep_stage_designs(tx, submitted),
        skill !== null,
      );
      const profile = {
        ...resolved.worker_profile,
        default_account_id: worker_account(
          tx,
          resolved.worker_profile.default_backend,
          resolved.worker_profile.default_account_id,
        ),
      };
      const definition = { ...resolved, worker_profile: profile };
      require_usable_model(
        tx,
        require_conversation_backend_key(profile.default_backend),
        profile.default_model,
        home_machine_id(tx),
        profile.default_account_id,
      );
      const name = profile.specialist_skill;
      if (stored?.worker_profile.specialist_skill !== name) {
        if (!is_new_skill_name(name))
          fail(
            `The skill name "${name}" is not valid. Use lowercase letters a to z, digits, hyphens and underscores. Start with a letter or a digit.`,
            { skill_name: name },
          );
        // Old names can have capitals. Agent launches and Mac disks treat both spellings as one name.
        if (read_skill_source_rows(tx).some((row) => row.skill_name.toLowerCase() === name))
          fail(`The skill name "${name}" is taken. Choose another skill name.`, {
            skill_name: name,
          });
      }
      const patch = skill === null ? null : normalize_skill_patch(name, skill);
      const body = render_workflow_guide(definition);
      if (patch && 'markdown_body' in patch && patch.markdown_body !== body)
        fail('specialist body is generated from the structured workflow', {
          field: 'markdown_body',
        });
      const description = patch
        ? (patch.description ?? definition.label)
        : has_skill(tx, name)
          ? read_skill(tx, name).description
          : definition.label;
      const text = has_skill(tx, name)
        ? render_skill_from_existing_frontmatter(read_skill_source(tx, name), {
            expected_skill_name: name,
            description,
            markdown_body: body,
          })
        : render_new_skill(name, description, body);
      parse_skill(text, name);
      write_skill_source(tx, name, text, { now: options.now, generated_from_workflow: true });
      const before = find_definition(tx, definition.worker_type);
      write_definition(tx, definition, options.now, options.change);
      if (options.author !== null)
        record_commands(
          tx,
          { kind: 'worker_type_command', owner_id: definition.worker_type },
          workflow_commands(definition.stages),
          {
            now: options.now,
            author: options.author,
            before: workflow_commands(before?.stages ?? []),
          },
        );
      with_save(tx);
      return { definition: read_definition(tx, definition.worker_type), text };
    });
    database.read(load_worker_runtime_definitions);
    try {
      publish_skill(database, root, definition.worker_profile.specialist_skill, text);
    } catch (error) {
      if (error instanceof PlannerError && error.code === 'skill_save_incomplete')
        throw new PlannerError(error.code, error.message, {
          ...error.detail,
          worker_type: definition.worker_type,
          definition_saved: true,
        });
      throw error;
    }
    return definition;
  });
}
export function read_worker_type_learning(sql: ReadSql, worker_type: string): WorkerTypeLearning {
  return read_type_learning(sql, read_definition(sql, worker_type));
}
/** What the memory read before its model wrote. */
export interface SeenStage {
  readonly stage: StageDefinition;
  readonly guidance_locked: boolean;
  readonly locked_questions: readonly string[];
}
/**
 * The memory wrote this text for a stage. It is a version at once, and the answer is its number,
 * except when it needs a yes or when a lock keeps the first one out. Nothing is saved when somebody
 * changed the stage or a lock while the model wrote.
 */
export function save_learned_guidance(
  database: Database,
  worker_type: string,
  stage_id: string,
  written: WaitingGuidance,
  seen: SeenStage,
  options: SaveOptions,
): number | 'waits' | 'changed_meanwhile' {
  const { stage, locks } = database.read((sql) => {
    const definition = find_definition(sql, worker_type);
    return {
      stage: definition?.stages.find(({ id }) => id === stage_id),
      locks: definition && read_type_learning(sql, definition).stages[stage_id],
    };
  });
  if (
    stage === undefined ||
    !locks ||
    !isDeepStrictEqual(text_of(stage), text_of(seen.stage)) ||
    locks.guidance_locked !== seen.guidance_locked ||
    !isDeepStrictEqual(locks.locked_questions, seen.locked_questions)
  )
    return 'changed_meanwhile';
  if ((stage.learned || !locks.guidance_locked) && !needs_a_yes(written.reason, locks.versions))
    return put_into_use(database, worker_type, stage_id, written, options);
  database.write((tx) => write_waiting_guidance(tx, worker_type, stage_id, written));
  return 'waits';
}
export const quoted = (lines: readonly string[]) => lines.map((line) => `"${line}"`).join(', ');
/** What the User locked stays, and a newer text that does not fit a lock waits next to it. */
function put_into_use(
  database: Database,
  worker_type: string,
  stage_id: string,
  written: WaitingGuidance,
  options: SaveOptions,
): number {
  const { definition, learning } = database.read((sql) => {
    const definition = read_definition(sql, worker_type);
    return { definition, learning: read_type_learning(sql, definition) };
  });
  const stage = definition.stages.find(({ id }) => id === stage_id)!;
  const { guidance_locked, locked_questions } = learning.stages[stage_id]!;
  const kept = (stage.review_questions ?? []).filter((one) => locked_questions.includes(one));
  const others = written.review_questions.filter((one) => !kept.includes(one));
  const { learned: before, ...rest } = stage;
  const learned = guidance_locked ? before : written.learned;
  const takes_back = written.hard_facts !== undefined && before !== undefined;
  const next: StageDefinition = {
    ...rest,
    ...(learned ? { learned } : {}),
    instructions: guidance_locked ? stage.instructions : (written.hard_facts ?? stage.instructions),
    review_questions: [...kept, ...others].slice(0, Math.max(MAX_LEARNED_QUESTIONS, kept.length)),
  };
  const saved = save_worker_type_definition(
    database,
    { ...definition, stages: definition.stages.map((one) => (one === stage ? next : one)) },
    null,
    {
      ...options,
      author: null,
      change: {
        by: { kind: 'memory', id: '' },
        reason: !takes_back
          ? written.reason
          : guidance_locked
            ? 'Only the questions changed, because the text is locked.'
            : `${written.reason.replace(/[.\s]+$/, '')}. These lines no longer hold, so they went away: ${quoted(written.left_out ?? [])}`,
        problem: written.problem,
      },
    },
    definition,
    (tx) =>
      write_waiting_guidance(
        tx,
        worker_type,
        stage_id,
        guidance_locked && (written.learned !== before || takes_back) ? written : null,
      ),
  );
  return saved.stages.find(({ id }) => id === stage_id)?.version ?? 1;
}
/**
 * The yes of the User for some stages of one Worker type. `read` has the texts that the User read,
 * by stage, because the memory can write a newer one meanwhile.
 */
export function use_learned_guidance(
  database: Database,
  worker_type: string,
  read: Readonly<Record<string, WaitingGuidance>>,
  options: SaveOptions,
): void {
  const { stages } = database.read((sql) => read_worker_type_learning(sql, worker_type));
  for (const [id, text] of Object.entries(read))
    if (stages[id]?.guidance_locked !== false || !isDeepStrictEqual(stages[id].waiting, text))
      throw new PlannerError('revision_conflict', 'The memory wrote a newer text');
  for (const [id, text] of Object.entries(read))
    put_into_use(database, worker_type, id, text, options);
}
/** Waiting texts of the memory go into use as soon as neither a lock nor the User holds them. */
export function use_free_guidance(database: Database, options: SaveOptions): void {
  const free = database.read((sql) =>
    read_definitions(sql).flatMap((definition) =>
      Object.entries(read_type_learning(sql, definition).stages).flatMap(
        ([id, { waiting, guidance_locked, versions }]) =>
          waiting && !guidance_locked && !needs_a_yes(waiting.reason, versions)
            ? [{ type: definition.worker_type, read: { [id]: waiting } }]
            : [],
      ),
    ),
  );
  for (const { type, read } of free)
    try {
      use_learned_guidance(database, type, read, options);
    } catch (error) {
      console.error(`A waiting text of ${type} could not go into use`, error);
    }
}
/**
 * The User takes the newer texts of one stage back. What they locked stays. Open Tickets that have
 * one of these texts and did not start the stage follow, so no Worker gets it any more.
 */
export function go_back_to_version(
  database: Database,
  worker_type: string,
  { stage: stage_id, version }: { readonly stage: string; readonly version: number },
  options: SaveOptions & { readonly by: GuidanceChange['by'] },
): void {
  const { definition, learning } = database.read((sql) => {
    const definition = read_definition(sql, worker_type);
    return { definition, learning: read_type_learning(sql, definition).stages[stage_id] };
  });
  const stage = definition.stages.find(({ id }) => id === stage_id);
  const back = learning?.versions.find((one) => one.version === version);
  if (!stage || !learning || !back)
    throw new PlannerError('not_found', 'The stage or the version is not there any more', {
      stage: stage_id,
      version,
    });
  const { guidance_locked, locked_questions } = learning;
  // A text without a paragraph is the whole guidance, so it cannot stand next to a locked one.
  const keeps_text = guidance_locked && !(stage.learned && back.learned);
  const kept = (stage.review_questions ?? []).filter(
    (one) => locked_questions.includes(one) && !back.review_questions.includes(one),
  );
  const { learned: _learned, ...rest } = stage;
  const learned = guidance_locked ? stage.learned : back.learned;
  const next: StageDefinition = {
    ...rest,
    ...(learned ? { learned } : {}),
    instructions: keeps_text ? stage.instructions : back.instructions,
    review_questions: [...kept, ...back.review_questions],
  };
  save_worker_type_definition(
    database,
    { ...definition, stages: definition.stages.map((one) => (one === stage ? next : one)) },
    null,
    {
      ...options,
      author: null,
      change: { by: options.by, reason: `Back to version ${version}.`, went_back_to: version },
    },
    definition,
    (tx) =>
      apply(tx, 'guidance_taken_back', worker_type, {
        stage: read_definition(tx, worker_type).stages.find(({ id }) => id === stage_id)!,
        taken_back: learning.versions.filter((one) => one.version > version),
        now: options.now,
      }),
  );
}
export function save_model_advice(database: Database, worker_type: string, advice: string): void {
  database.write((tx) => write_advice(tx, worker_type, advice));
}
export function change_guidance_lock(
  database: Database,
  worker_type: string,
  lock: Parameters<typeof set_lock>[2],
): void {
  database.write((tx) => set_lock(tx, read_definition(tx, worker_type), lock));
}
export function delete_worker_type_definition(database: Database, worker_type: string): void {
  database.write((tx) => delete_definition(tx, worker_type));
  database.read(load_worker_runtime_definitions);
}
export function save_specialist_skill(
  database: Database,
  worker_type: string,
  payload: Record<string, unknown>,
  options: { now: number; database_parent: string },
): ManagedWorkerSettings {
  const registry = configured_worker_type_registry();
  save_skill(
    database,
    registry.require(worker_type).worker_profile.specialist_skill,
    payload,
    options,
  );
  return database.read((sql) => read_worker_settings(sql, registry, worker_type));
}
export function save_chief_skill(
  database: Database,
  payload: Record<string, unknown>,
  options: { now: number; database_parent: string },
): ManagedChiefSettings {
  save_skill(database, CHIEF_SKILL_NAME, payload, options);
  return database.read(read_chief_settings);
}
