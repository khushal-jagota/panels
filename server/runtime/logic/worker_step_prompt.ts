import { DISCUSSION_RULE } from '../../tickets/logic/discussion.ts';
import { CHIEF_LABEL, reviewerLabel } from '../../shared/identity.ts';
import { CHIEF_ID } from '../../managers/supervisors.ts';
import type { Ticket } from '../../tickets/contracts.ts';
import { stage_ownership_mode, gating_field } from '../../tickets/logic/rules/stages.ts';
import {
  brief_field,
  first_round,
  is_failed,
  is_sent_back,
  last_round,
  stage_before,
} from '../../tickets/logic/rules/rounds.ts';
import type { WorkflowDefinition } from '../../worker_types/contracts.ts';
import { asks_worker_to_design, shape_of } from '../../tickets/logic/proposal_parts/contracts.ts';
import {
  CARD_INSTRUCTIONS,
  change_instructions,
  filing_instructions,
} from '../../tickets/logic/proposal_parts/filing.ts';
import { where_stage_stands, type StagesInFiles } from '../../starting_files/stage_files.ts';
import { render_workflow_guide, stage_owner_label } from '../../worker_types/guidance.ts';
function first_read(ticket: Ticket): string {
  const brief = brief_field(ticket);
  return `staff ticket show ${brief ?? 'workflow'}`;
}
export const READ_LAST_DECISION =
  'Read the note of the last decision with staff ticket show --decision.';
export const FOLLOW_YOUR_WORKFLOW_GUIDE =
  'Follow this Ticket’s workflow guide. ' +
  'Read the full guide again with staff ticket show workflow if needed.';
function supervisor_words(ticket: Ticket): [name: string, recipient: string] {
  return ticket.manager_id !== CHIEF_ID
    ? ['your Manager', `--manager ${ticket.manager_id}`]
    : [CHIEF_LABEL, '--chief'];
}
/** The Worker skill sends a question to the next Reviewer, and an agent there cannot answer. */
function agent_reviewer_text(ticket: Ticket): string {
  if (ticket.ceiling_holder.kind !== 'agent') return '';
  const [supervisor, recipient] = supervisor_words(ticket);
  return (
    ` The next Reviewer is ${reviewerLabel(ticket.ceiling_holder)}, an agent that cannot answer messages. ` +
    `For help or a blocker, write to ${supervisor} with \`staff send-message ${recipient}\`.`
  );
}
/** Part of the guide: a Worker cannot change its stages, and its Ticket can pass the place for one. */
export function new_stage_request(ticket: Ticket): string {
  const [supervisor, recipient] = supervisor_words(ticket);
  return (
    'If the User wants a separate step before or after a stage, or a check by someone else, for example “add a security review after this”, ' +
    `that is a new stage, and only ${supervisor} can add it. Ask with \`staff send-message ${recipient}\`, ` +
    'tell the User, and do not run `staff ticket propose` before the answer, or the Ticket passes the place for it. ' +
    'Any other work that the User asks for, for example “also run the slow tests before you finish”, is part of your current stage: do it.'
  );
}
/** The Worker knows the stage by the ID in its guide. */
function new_round_text(ticket: Ticket): string {
  const { stages } = ticket.workflow;
  const stage = stages.find(({ id }) => id === ticket.stage);
  if (!stage?.repeats) return '';
  const last = last_round(ticket.workflow, stage)!;
  return (
    ` '${stage.label}' is a new round of '${first_round(ticket.workflow, stage).label}' with the same instructions, ` +
    `because the proposal of '${last.label}' was sent back. That proposal stays in the Ticket: staff ticket show ${last.gating_field}.`
  );
}
/** How to file the stage. After Send back, Regular Staff still has the parts of the last text. */
function proposal_help(ticket: Ticket, has_last_text: boolean): string | null {
  const stage = ticket.workflow.stages.find(({ id }) => id === ticket.stage);
  if (!stage?.gating_field) return null;
  const structure = shape_of(stage);
  return [
    ...(has_last_text ? [change_instructions(structure, stage.gating_field)] : []),
    filing_instructions(structure),
    ...(asks_worker_to_design(stage, ticket.stage_reviewers[stage.id]?.kind === 'owner')
      ? [CARD_INSTRUCTIONS]
      : []),
  ].join('\n\n');
}
export interface WorkerStepInput {
  name: string;
  text: string;
  quoted: boolean;
}
export class WorkerStepPrompt {
  readonly inputs: readonly WorkerStepInput[];
  constructor(values: { inputs: readonly WorkerStepInput[] }) {
    this.inputs = values.inputs;
  }
  get model_text(): string {
    return this.inputs.map(_render_worker_step_input).join('\n\n');
  }
}
export function compose_worker_step_prompt(
  ticket: Ticket,
  options: {
    worker_type_definition: WorkflowDefinition;
    resume_reason?: string | null;
    /** The stage before this one was a command stage, and this is its last run. */
    previous_command_run?: { run_record: string; checkout_changed: boolean } | null;
    last_decision_has_note?: boolean;
    /** Regular Staff has the text that a Send back returned. */
    has_last_text?: boolean;
    stages_in_files?: StagesInFiles;
  },
): WorkerStepPrompt {
  const field = gating_field(options.worker_type_definition, ticket.stage) ?? 'the next step';
  const ownership = stage_ownership_mode(ticket.stage, options);
  const owner_label = stage_owner_label(ownership);
  const waits_for_review = ticket.stage_reviewers[ticket.stage] !== null;
  let instruction =
    `Work ticket ${ticket.id} — ${ticket.title}. It is at Stage '${ticket.stage}'. ` +
    (options.last_decision_has_note ? READ_LAST_DECISION + ' ' : '') +
    (options.last_decision_has_note || options.has_last_text || options.resume_reason != null
      ? DISCUSSION_RULE + ' '
      : '') +
    (ownership === 'user'
      ? `Unless already waiting for the User, open or resume the collaborative discussion for the '${field}' field. ` +
        'Ask bounded questions as needed. Do not file a ' +
        'proposal until the discussion has enough shared understanding and any User request to wait has ended. ' +
        (waits_for_review
          ? 'The Reviewer decides on the proposal. '
          : 'Regular Staff accepts the proposal automatically after the discussion. ')
      : `Outside a discussion, complete and propose the '${field}' field. ` +
        (waits_for_review
          ? 'The Reviewer decides on the proposal. '
          : 'Regular Staff accepts the proposal automatically. ')) +
    "Do the work that this Stage's instructions ask for before you propose. " +
    'Do not repeat an external action that is already complete. ' +
    `Stage owner: ${owner_label}.`;
  instruction += new_round_text(ticket) + agent_reviewer_text(ticket);
  if (options.resume_reason != null)
    instruction =
      `Your last turn on this step was cut off: ${options.resume_reason}. ` +
      'Check what it left behind, and do not repeat an external action that may already have happened. ' +
      instruction;
  const before = stage_before(options.worker_type_definition, ticket.stage);
  const failed =
    before?.gating_field && is_failed(ticket, before.gating_field) ? before : undefined;
  if (failed)
    instruction =
      `The command of the Stage before this one, '${failed.label}', failed. How it ended is below. ` +
      'After this Regular Staff runs the command again, so you do not start it. ' +
      instruction;
  else if (before?.ownership_mode === 'command' && options.previous_command_run)
    instruction =
      `The Stage before this one, '${before.label}', was a command that Regular Staff ran. ` +
      `Its run record is in your Ticket folder at artifacts/${options.previous_command_run.run_record}/ ` +
      `and its accepted output is the '${before.gating_field}' field. ` +
      (options.previous_command_run.checkout_changed
        ? 'The checkout changed during that run. '
        : '') +
      instruction;
  const brief_name = brief_field(ticket);
  const brief =
    brief_name === null || is_sent_back(ticket, brief_name)
      ? undefined
      : ticket.field_values[brief_name];
  // Never send a clipped Brief. Large fields stay available through the CLI.
  const include_brief = brief && brief.length <= 16_384;
  instruction += include_brief
    ? ` Read the complete Brief below first. If you suspect later edits, read ${first_read(ticket)} in full.`
    : ` Read your Ticket first: ${first_read(ticket)}. Read the entire result in sections if needed.`;
  if (options.stages_in_files)
    instruction += ` ${where_stage_stands(ticket.workflow, ticket.stage, options.stages_in_files)}`;
  else {
    if (ticket.workflow.specialist_skill)
      instruction += ` Specialist skill: ${ticket.workflow.specialist_skill}. Read it in full if missing from context.`;
    instruction += ` ${FOLLOW_YOUR_WORKFLOW_GUIDE}`;
  }
  if (ticket.starting_branch)
    instruction += ` The Ticket starting branch is ${ticket.starting_branch}. Target it for the pull request unless the Ticket explicitly names another target.`;
  const help = proposal_help(ticket, options.has_last_text ?? false);
  return new WorkerStepPrompt({
    inputs: [
      {
        name: 'stage instruction',
        text: instruction,
        quoted: false,
      },
      ...(include_brief ? [{ name: 'Ticket Brief', text: brief, quoted: true }] : []),
      ...(failed
        ? [
            {
              name: 'How the command failed',
              text: ticket.field_values[failed.gating_field!]!,
              quoted: true,
            },
          ]
        : []),
      ...(help ? [{ name: 'How to file this proposal', text: help, quoted: true }] : []),
    ],
  });
}
/** What a step is about. The guide around it says nothing about the work. */
export function subject_of_worker_step(text: string): string {
  const title = / ticket \S+ — (.+?)(?:\. It is at|, at) Stage '/u.exec(text)?.[1];
  const brief = /\[Ticket Brief\]\n(.*?)\n\[\/Ticket Brief\]/su.exec(text)?.[1];
  return [title, brief].filter(Boolean).join('\n');
}
function _render_worker_step_input(item: WorkerStepInput): string {
  return item.quoted ? `[${item.name}]\n${item.text}\n[/${item.name}]` : item.text;
}

export function worker_step_memory_loss_prompt(
  ticket: Ticket,
  has_last_text = false,
  repositories_text = '',
  stages_in_files: StagesInFiles = null,
): string {
  const help = proposal_help(ticket, has_last_text);
  return (
    'Your context was compacted, so the conversation you were working from is gone. ' +
    `Re-read your Ticket with ${first_read(ticket)}, read the full result` +
    (stages_in_files
      ? `. Then read again the files that your home marks "At the start", and the file of your stage. ${where_stage_stands(ticket.workflow, ticket.stage, stages_in_files)} `
      : ' and reload panels and panels-worker. ' +
        (ticket.workflow.specialist_skill
          ? `Reload ${ticket.workflow.specialist_skill} in full. `
          : '') +
        'Follow this Ticket’s workflow guide. ') +
    READ_LAST_DECISION +
    ' ' +
    DISCUSSION_RULE +
    agent_reviewer_text(ticket) +
    (stages_in_files
      ? ''
      : '\n\n[Ticket workflow guidance]\n' +
        render_workflow_guide(ticket.workflow) +
        '\n[/Ticket workflow guidance]') +
    '\n\n' +
    new_stage_request(ticket) +
    (help ? `\n\n[How to file this proposal]\n${help}\n[/How to file this proposal]` : '') +
    (ticket.starting_branch
      ? `\n\nThe Ticket starting branch is ${ticket.starting_branch}. Target it for the pull request unless the Ticket explicitly names another target.`
      : '') +
    repositories_text
  );
}

export function mid_step_memory_loss_prompt(
  ticket: Ticket,
  has_last_text = false,
  repositories_text = '',
  stages_in_files: StagesInFiles = null,
): string {
  return (
    `You are part-way through a step on ticket ${ticket.id} — ${ticket.title}, at Stage '${ticket.stage}'. ` +
    worker_step_memory_loss_prompt(ticket, has_last_text, repositories_text, stages_in_files)
  );
}
