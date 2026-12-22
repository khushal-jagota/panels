/**
 * Before the ts_20261203_retire_goals step drops the goals table, each goal is copied to files,
 * so a failed step leaves the goals as they were.
 */
import BetterSqlite3 from 'better-sqlite3';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse_numeric_json, stringify_numeric_json } from '../../core/http/numeric_json.ts';

interface GoalRow {
  id: string;
  holder_kind: 'chief' | 'manager';
  holder_id: string | null;
  kind: string;
  completed: number;
  deadline: string | null;
  page: string;
  primary_chart: string | null;
  primary_checklist_block_id: string | null;
  completion_rule: string | null;
  completion_date: string | null;
  [column: string]: unknown;
}

function goals_table(path: string): boolean {
  const connection = new BetterSqlite3(path, { readonly: true, fileMustExist: true });
  try {
    return Boolean(
      connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'").get(),
    );
  } finally {
    connection.close();
  }
}

function checklist_done(page: unknown, id: string): boolean | null {
  let found: boolean | null = null;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value !== null && typeof value === 'object') {
      const block = value as Record<string, unknown>;
      if (block.type === 'checklist' && block.id === id && Array.isArray(block.items))
        found =
          block.items.length > 0 &&
          block.items.every((item) => (item as { state?: unknown }).state === 'done');
      Object.values(block).forEach(visit);
    }
  };
  visit(page);
  return found;
}

function outcome(goal: GoalRow, page: unknown, today: string) {
  const completed =
    goal.kind === 'quantitative' && goal.completion_rule !== null
      ? goal.completion_date !== null
      : goal.primary_checklist_block_id === null
        ? goal.completed === 1
        : checklist_done(page, goal.primary_checklist_block_id) === true;
  let result: string;
  if (goal.deadline === null) result = 'undated';
  else if (completed)
    result =
      goal.completion_date === null
        ? 'unknown'
        : goal.completion_date <= goal.deadline
          ? 'hit'
          : 'miss';
  else result = goal.deadline < today ? 'miss' : 'pending';
  return { completed, outcome: result };
}

export function goal_holder_folder(data_folder: string, goal: GoalRow): string {
  const holder =
    goal.holder_kind === 'manager'
      ? join(data_folder, 'files', 'sprint-items', goal.holder_id!)
      : join(data_folder, 'files', 'chief');
  return join(holder, 'artifacts', 'goals', goal.id);
}

export function export_goal_files(database: string, today: string): string[] {
  if (!goals_table(database)) return [];
  const data_folder = dirname(database);
  const connection = new BetterSqlite3(database, { readonly: true, fileMustExist: true });
  let goals: GoalRow[];
  try {
    goals = connection.prepare('SELECT * FROM goals ORDER BY id').all() as GoalRow[];
  } finally {
    connection.close();
  }
  for (const goal of goals) {
    const target = goal_holder_folder(data_folder, goal);
    mkdirSync(target, { recursive: true });
    const source = join(data_folder, 'files', 'goals', goal.id);
    if (existsSync(source)) cpSync(source, target, { recursive: true, force: true });
    const page = parse_numeric_json(goal.page);
    const record = {
      ...goal,
      active: goal.active === 1,
      completed: goal.completed === 1,
      page,
      primary_chart: goal.primary_chart === null ? null : parse_numeric_json(goal.primary_chart),
      completion_rule:
        goal.completion_rule === null ? null : parse_numeric_json(goal.completion_rule),
      retired_on: today,
      ...(({ completed, outcome: result }) => ({
        effective_completed: completed,
        outcome: result,
      }))(outcome(goal, page, today)),
    };
    writeFileSync(join(target, 'goal.json'), stringify_numeric_json(record) + '\n');
  }
  return goals.map((goal) => goal.id);
}

export function remove_goal_files(database: string): void {
  if (goals_table(database)) return;
  rmSync(join(dirname(database), 'files', 'goals'), { recursive: true, force: true });
}
