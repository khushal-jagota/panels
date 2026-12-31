/** The versions and the locks of the guidance of each stage. The write door of a Worker type keeps them. */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  SavedStageVersion,
  StageGuidanceText,
  StageLearning,
  WaitingGuidance,
  WorkerTypeLearning,
} from '../shared/workflow.ts';
import type { StageDefinition, WorkerTypeDefinition } from './contracts.ts';

/** Who changed the text and why. `memory` is the agent that writes the guidance. */
export interface GuidanceChange {
  readonly by: { readonly kind: string; readonly id: string };
  readonly reason?: string | null;
  readonly problem?: string | null;
  /** The User went back to this version. */
  readonly went_back_to?: number;
}
/** The page saves each edit by itself, so edits that follow each other are one version. */
const ONE_EDIT_SECONDS = 600;

export const text_of = (stage: StageDefinition): StageGuidanceText => ({
  learned: stage.learned ?? '',
  instructions: stage.instructions,
  review_questions: [...(stage.review_questions ?? [])],
  ...(stage.structure ? { structure: stage.structure } : {}),
  ...(stage.design ? { design: stage.design } : {}),
});
interface VersionRow {
  stage_id: string;
  version: number;
  saved_at: number;
  saved_by_kind: string | null;
  saved_by_id: string | null;
  reason: string | null;
  problem: string | null;
  text_json: string;
  home_began: number | null;
}
function add_version(
  tx: TransactionSql,
  worker_type: string,
  stage_id: string,
  version: number,
  saved_at: number,
  text: StageGuidanceText,
  change?: GuidanceChange,
): void {
  tx.run(
    `INSERT OR IGNORE INTO stage_versions
      (worker_type,stage_id,version,saved_at,saved_by_kind,saved_by_id,reason,problem,text_json)
      VALUES(?,?,?,?,?,?,?,?,?)`,
    [
      worker_type,
      stage_id,
      version,
      saved_at,
      change?.by.kind ?? null,
      change?.by.id ?? null,
      change?.reason ?? null,
      change?.problem ?? null,
      JSON.stringify(
        change?.went_back_to === undefined ? text : { ...text, went_back_to: change.went_back_to },
      ),
    ],
  );
}

/** Gives each stage its version. A caller cannot choose one. */
export function with_versions(
  stored: WorkerTypeDefinition | null,
  next: WorkerTypeDefinition,
  one_edit: (stage_id: string) => boolean,
  last_version: (stage_id: string) => number,
): WorkerTypeDefinition {
  return {
    ...next,
    stages: next.stages.map(({ version: _given, ...stage }) => {
      const before = stored?.stages.find(({ id }) => id === stage.id);
      if (before === undefined) {
        // A stage that was removed and comes back goes on after its last version.
        const last = last_version(stage.id);
        return last ? { ...stage, version: last + 1 } : stage;
      }
      const changed = !isDeepStrictEqual(text_of(before), text_of(stage)) && !one_edit(stage.id);
      const version = (before.version ?? 1) + (changed ? 1 : 0);
      return version === 1 ? stage : { ...stage, version };
    }),
  };
}
export const last_version_of =
  (sql: ReadSql, worker_type: string) =>
  (stage_id: string): number =>
    sql.get<{ version: number | null }>(
      'SELECT MAX(version) AS version FROM stage_versions WHERE worker_type=? AND stage_id=?',
      [worker_type, stage_id],
    )!.version ?? 0;
export function follows_an_edit_of_the_user(
  sql: ReadSql,
  worker_type: string,
  change: GuidanceChange | undefined,
  now: number,
): (stage_id: string) => boolean {
  return (stage_id) => {
    if (change?.by.kind !== 'owner' || change.went_back_to !== undefined) return false;
    const last = sql.get<{ saved_by_kind: string | null; saved_at: number; went_back: number }>(
      `SELECT saved_by_kind,saved_at,
         json_extract(text_json,'$.went_back_to') IS NOT NULL AS went_back FROM stage_versions WHERE worker_type=? AND stage_id=?
       ORDER BY version DESC LIMIT 1`,
      [worker_type, stage_id],
    );
    return (
      last?.saved_by_kind === 'owner' && !last.went_back && now - last.saved_at < ONE_EDIT_SECONDS
    );
  };
}
/** Keeps the text of each changed stage, after the Worker type itself is saved. */
export function keep_versions(
  tx: TransactionSql,
  stored: WorkerTypeDefinition,
  saved: WorkerTypeDefinition,
  stored_at: number,
  now: number,
  change?: GuidanceChange,
): void {
  const { worker_type } = saved;
  // Each edit of another stage moves the date of the type, so only its first edit knows the date of the first texts.
  const first_text_at =
    tx.get<{ saved_at: number | null }>(
      'SELECT MIN(saved_at) AS saved_at FROM stage_versions WHERE worker_type=?',
      [worker_type],
    )!.saved_at ?? stored_at;
  for (const stage of saved.stages) {
    const before = stored.stages.find(({ id }) => id === stage.id);
    if (before === undefined || isDeepStrictEqual(text_of(before), text_of(stage))) continue;
    const present = before.version ?? 1;
    const version = stage.version ?? 1;
    add_version(tx, worker_type, stage.id, present, first_text_at, text_of(before));
    if (version === present)
      tx.run(
        'UPDATE stage_versions SET text_json=?,saved_at=? WHERE worker_type=? AND stage_id=? AND version=?',
        [JSON.stringify(text_of(stage)), now, worker_type, stage.id, version],
      );
    else add_version(tx, worker_type, stage.id, version, now, text_of(stage), change);
    follow_locks(tx, worker_type, before, stage);
    // The memory wrote the waiting text from the old one, so using it would undo this change.
    if (change?.by.kind !== 'memory' && read_stage_learning(tx, worker_type, stage.id).waiting) {
      write_waiting_guidance(tx, worker_type, stage.id, null);
      // A hand edit invalidates the draft, even if it adds no new evidence.
      tx.run(
        `INSERT OR REPLACE INTO learning_work(kind,subject_id,moment,state,next_try_at,created_at,updated_at)
         VALUES('guidance',?,?,'read',0,?,?)`,
        [`${worker_type}/${stage.id}`, `replace:${version}:${now}`, now, now],
      );
    }
  }
}
/** The lock of a question stays on it when somebody changes its words. */
function follow_locks(
  tx: TransactionSql,
  worker_type: string,
  before: StageDefinition,
  after: StageDefinition,
): void {
  const old = before.review_questions ?? [];
  const questions = after.review_questions ?? [];
  const { locked_questions: locked } = read_stage_learning(tx, worker_type, after.id);
  if (!locked.length) return;
  const kept = locked.flatMap((question) => {
    if (questions.includes(question)) return [question];
    const reworded = questions[old.indexOf(question)];
    return reworded !== undefined && !old.includes(reworded) ? [reworded] : [];
  });
  write_stage_learning(tx, worker_type, after.id, { locked_questions: kept });
}

interface LearningRow {
  stage_id: string;
  guidance_locked: number;
  locked_questions: string;
  waiting: string | null;
}
type StoredLearning = Omit<StageLearning, 'versions'>;
const learning_of = (row: LearningRow | undefined): StoredLearning => ({
  guidance_locked: row?.guidance_locked === 1,
  locked_questions: row ? (JSON.parse(row.locked_questions) as string[]) : [],
  waiting: row?.waiting ? (JSON.parse(row.waiting) as WaitingGuidance) : null,
});
export function read_stage_learning(
  sql: ReadSql,
  worker_type: string,
  stage_id: string,
): StoredLearning {
  return learning_of(
    sql.get<LearningRow>('SELECT * FROM stage_learning WHERE worker_type=? AND stage_id=?', [
      worker_type,
      stage_id,
    ]),
  );
}
function write_stage_learning(
  tx: TransactionSql,
  worker_type: string,
  stage_id: string,
  change: Partial<StoredLearning>,
): void {
  const next = { ...read_stage_learning(tx, worker_type, stage_id), ...change };
  tx.run(
    `INSERT INTO stage_learning(worker_type,stage_id,guidance_locked,locked_questions,waiting)
     VALUES(?,?,?,?,?) ON CONFLICT(worker_type,stage_id) DO UPDATE SET
     guidance_locked=excluded.guidance_locked,locked_questions=excluded.locked_questions,waiting=excluded.waiting`,
    [
      worker_type,
      stage_id,
      Number(next.guidance_locked),
      JSON.stringify(next.locked_questions),
      next.waiting === null ? null : JSON.stringify(next.waiting),
    ],
  );
}
/** A text that a lock keeps out, or that waits for the User. */
export function write_waiting_guidance(
  tx: TransactionSql,
  worker_type: string,
  stage_id: string,
  waiting: WaitingGuidance | null,
): void {
  write_stage_learning(tx, worker_type, stage_id, { waiting });
}
/** A lock on the paragraph, or on the question with these words. */
export function set_lock(
  tx: TransactionSql,
  definition: WorkerTypeDefinition,
  { stage: stage_id, question, locked }: { stage: string; question?: string; locked: boolean },
): void {
  const { worker_type } = definition;
  const stage = definition.stages.find(({ id }) => id === stage_id);
  if (stage === undefined || (question && !stage.review_questions?.includes(question)))
    throw new PlannerError('not_found', 'The stage or the question is not there any more', {
      stage: stage_id,
    });
  const { locked_questions } = read_stage_learning(tx, worker_type, stage_id);
  const others = locked_questions.filter((one) => one !== question);
  write_stage_learning(
    tx,
    worker_type,
    stage_id,
    question === undefined
      ? { guidance_locked: locked }
      : { locked_questions: locked ? [...others, question] : others },
  );
}

export function write_advice(tx: TransactionSql, worker_type: string, advice: string): void {
  tx.run(
    `INSERT INTO worker_type_learning(worker_type,advice) VALUES(?,?)
     ON CONFLICT(worker_type) DO UPDATE SET advice=excluded.advice`,
    [worker_type, advice],
  );
}
export function read_type_learning(
  sql: ReadSql,
  definition: WorkerTypeDefinition,
): WorkerTypeLearning {
  const { worker_type } = definition;
  const row = sql.get<{ advice: string }>(
    'SELECT advice FROM worker_type_learning WHERE worker_type=?',
    [worker_type],
  );
  const versions = Map.groupBy(
    sql.all<VersionRow>(
      // A shipped type has no date, so its first text has the day this Regular Staff began.
      `SELECT *,(SELECT started_at FROM attention_history_metadata) AS home_began
       FROM stage_versions WHERE worker_type=? ORDER BY stage_id,version DESC`,
      [worker_type],
    ),
    ({ stage_id }) => stage_id,
  );
  return {
    advice: row?.advice ?? '',
    stages: Object.fromEntries(
      definition.stages.map(({ id }) => [
        id,
        {
          ...read_stage_learning(sql, worker_type, id),
          versions: (versions.get(id) ?? []).map(saved_version),
        },
      ]),
    ),
  };
}
const saved_version = (row: VersionRow): SavedStageVersion => ({
  version: row.version,
  saved_at: row.saved_at || (row.home_began ?? 0),
  saved_by: row.saved_by_kind,
  reason: row.reason,
  problem: row.problem,
  ...(JSON.parse(row.text_json) as StageGuidanceText),
});
