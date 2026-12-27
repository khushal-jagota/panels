/** Add and remove the stages that a running Ticket has not reached. */
import { PlannerError, type Principal } from '../../../core/contracts.ts';
import { is_record } from '../../../core/records.ts';
import type {
  StageDefinition,
  TicketWorkflowDefinition,
  WorkflowDefinition,
} from '../../../worker_types/contracts.ts';
import { named_id, stage_from_author } from '../../../worker_types/store.ts';
import type { StageReviewers, Ticket, TicketEdit } from '../../contracts.ts';
import { parse_principal } from '../principals.ts';
import { eligible_holder } from './review.ts';
import { stage_index } from './stages.ts';
import { validate_workflow } from './workflow.ts';

/** The stages in one line, with the current one in brackets. */
export function stage_line(definition: WorkflowDefinition, stage: string): string {
  return definition.stages.map((s) => (s.id === stage ? `[${s.label}]` : s.label)).join(' → ');
}

const words = (error: unknown): string => {
  if (!(error instanceof PlannerError)) throw error;
  const detail = Object.keys(error.detail ?? {}).length ? ` ${JSON.stringify(error.detail)}` : '';
  return error.message + detail;
};

/** What the author gave for a stage, on top of the stage that it replaces. */
function stage_input(
  id: unknown,
  given: Record<string, unknown>,
  replaced: StageDefinition | undefined,
) {
  const {
    review_note: _note,
    review_note_by: _by,
    repeats: _repeats,
    ...kept
  }: Partial<StageDefinition> = replaced ?? {
    gating_field: String(id).replace(/^needs_/, ''),
    is_terminal: false,
    ownership_mode: 'worker',
  };
  const stage: Record<string, unknown> = { ...kept, ...given, id };
  if (given.ownership_mode !== undefined && given.ownership_mode !== 'command' && !given.command) {
    delete stage.command;
    delete stage.after_fail;
  }
  for (const [key, value] of Object.entries(given)) if (value === null) delete stage[key];
  return stage;
}

export function change_stages(
  t: Ticket,
  edit: Pick<TicketEdit, 'add_stages' | 'remove_stages'>,
  supervisor: Principal,
): { workflow: TicketWorkflowDefinition; stage_reviewers: StageReviewers } {
  const { stages } = t.workflow;
  const at = stage_index(t.workflow, t.stage);
  const problems: string[] = [];
  const refuse = (): never => {
    throw new PlannerError(
      'validation',
      `Nothing changed. ${problems.length === 1 ? '1 problem' : `${problems.length} problems`}:\n` +
        problems.map((problem) => `- ${problem}\n`).join('') +
        `Now: ${stage_line(t.workflow, t.stage)}. [ ] is the current stage.`,
    );
  };
  if (stages[at]!.is_terminal) {
    problems.push('The Ticket is at its end, so it has no stages ahead.');
    return refuse();
  }
  const find = (name: unknown) => stages.find((s) => s.id === name || s.gating_field === name);
  const reached = (s: StageDefinition) =>
    stages.indexOf(s) < at ? 'is finished' : stages.indexOf(s) === at ? 'is the current stage' : '';
  const ahead = stages.slice(at + 1).map((s) => s.id);
  const removable = ahead.slice(0, -1).join(', ') || 'none';

  const gone = new Set<StageDefinition>();
  for (const name of edit.remove_stages ?? []) {
    const s = find(name);
    if (!s) problems.push(`remove_stages: no stage is named ${name}. Stages ahead: ${removable}.`);
    else if (s.is_terminal) problems.push(`remove_stages: ${s.id} always stays.`);
    else if (reached(s))
      problems.push(
        `remove_stages: ${s.id} ${reached(s)}. Only the stages ahead can change: ${removable}.`,
      );
    else gone.add(s);
  }

  const added: StageDefinition[] = [];
  const placed = new Map<StageDefinition, StageDefinition[]>();
  const named: StageReviewers = {};
  for (const [i, raw] of (edit.add_stages ?? []).entries()) {
    const title = is_record(raw) && (raw.label ?? raw.id);
    const problem = (text: string) =>
      problems.push(`add_stages[${i}]${title ? ` (${title})` : ''}: ${text}`);
    if (!is_record(raw)) {
      problem('must be an object.');
      continue;
    }
    const { before, reviewer, ...given } = raw;
    const next = before === undefined ? undefined : find(before);
    if (!next)
      problem(
        before === undefined
          ? `before is missing. Name the stage that follows it: ${ahead.join(', ')}.`
          : `before names no stage ${JSON.stringify(before)}. Choose from: ${ahead.join(', ')}.`,
      );
    else if (reached(next))
      problem(
        `${next.id} ${reached(next)}, so nothing can go before it. Choose from: ${ahead.join(', ')}.`,
      );
    if (typeof given.label !== 'string' && !given.id) {
      problem('label is missing.');
      continue;
    }
    const id = given.id ?? named_id(given.label);
    const same = find(id);
    const old = same && gone.has(same) ? same : undefined;
    let stage: StageDefinition;
    try {
      stage = stage_from_author(stage_input(old?.id ?? id, given, old));
      // A new round after a fail stands ahead, and it stays a round when somebody changes it.
      if (old?.repeats) stage = { ...stage, repeats: old.repeats };
    } catch (error) {
      problem(words(error));
      continue;
    }
    if (reviewer !== undefined) {
      try {
        named[stage.id] = parse_principal(reviewer, 'reviewer');
      } catch (error) {
        problem(words(error));
      }
      const holder = named[stage.id];
      if (holder && !eligible_holder(holder, supervisor.id))
        problem(
          `the Reviewer must be the User, this Ticket's supervisor (${JSON.stringify(supervisor)}), an agent or null.`,
        );
    }
    added.push(stage);
    if (next) placed.set(next, [...(placed.get(next) ?? []), stage]);
  }
  if (problems.length) return refuse();

  const result = stages.flatMap((s) => [...(placed.get(s) ?? []), ...(gone.has(s) ? [] : [s])]);
  const workflow: TicketWorkflowDefinition = {
    ...t.workflow,
    stages: result,
    // The apps draw their rows in the order of the fields.
    fields: result
      .filter((s) => !s.is_terminal)
      .map((s) =>
        added.includes(s)
          ? { id: s.gating_field!, label: s.label }
          : t.workflow.fields.find((f) => f.id === s.gating_field)!,
      ),
  };
  try {
    validate_workflow(workflow, 'saved');
  } catch (error) {
    problems.push(words(error));
    return refuse();
  }

  const reviewers: StageReviewers = {};
  for (const s of result.slice(at))
    if (!s.is_terminal)
      reviewers[s.id] =
        s.id in named
          ? named[s.id]!
          : t.stage_reviewers[s.id] !== undefined
            ? t.stage_reviewers[s.id]!
            : supervisor;
  for (const s of gone) {
    const reviewer = t.stage_reviewers[s.id];
    if (!reviewer || added.some((a) => a.id === s.id)) continue;
    const later = stages.slice(stages.indexOf(s) + 1).find((other) => !gone.has(other))!;
    const end = result.indexOf(later);
    let start = end;
    while (added.includes(result[start - 1]!)) start -= 1;
    const in_its_place = result.slice(start, end);
    if (reviewer.kind === 'owner' && in_its_place.some((a) => named[a.id]?.kind === 'owner'))
      continue;
    const target = in_its_place[0] ?? (later.is_terminal ? result[end - 1]! : later);
    if (reviewer.kind === 'owner' || (!reviewers[target.id] && !(target.id in named)))
      reviewers[target.id] = reviewer;
  }
  return { workflow, stage_reviewers: reviewers };
}
