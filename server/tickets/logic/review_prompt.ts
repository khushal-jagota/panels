import { supervisor_with_id } from '../../managers/supervisors.ts';
import { worker_stage } from '../../worker_types/guidance.ts';
import type { Ticket } from '../contracts.ts';
import { is_one_text, shape_of } from './proposal_parts/contracts.ts';
import { questions_for_review, review_questions_text } from './review_questions.ts';
import { first_round, is_failed, last_round, stage_before } from './rules/rounds.ts';

/** All that an agent needs to judge the proposal that waits for it, and how it answers. */
export function compose_review_prompt(ticket: Ticket): string {
  const { workflow, id } = ticket;
  const stage = workflow.stages.find((s) => s.id === ticket.stage)!;
  const proposal = ticket.pending_proposal!;
  const questions = questions_for_review(workflow, stage.id);
  const before = stage_before(workflow, stage.id);
  const last = last_round(workflow, stage);
  const supervisor = supervisor_with_id(ticket.manager_id);
  const show = `panels ticket show ${id}`;
  const number = `--proposal-id ${ticket.proposal_id}`;
  return [
    `Review the ${stage.label} of Ticket \`${id}\` (${ticket.title}). Its proposal waits for your decision.`,
    ...(stage.learned || stage.instructions
      ? [
          `[Instructions that the Worker got for ${first_round(workflow, stage).label}]\n${[worker_stage(stage).learned, stage.instructions].filter(Boolean).join('\n\n')}\n[/Instructions]`,
        ]
      : []),
    `[Proposal #${ticket.proposal_id}]\n${proposal.body}\n[/Proposal]`,
    ...(questions.length ? [review_questions_text(questions)] : []),
    [
      'Read what you need before you decide:',
      ...(before
        ? [`- The Brief and the other results: \`${show}\`, then \`${show} <part>\`.`]
        : []),
      ...(last
        ? [
            is_failed(ticket, last.gating_field!)
              ? `- How the command failed before this run: \`${show} ${last.gating_field}\`.`
              : `- The proposal that was sent back before this one: \`${show} ${last.gating_field}\`. The reason: \`${show} --decision\`.`,
          ]
        : []),
      ...(!is_one_text(shape_of(stage))
        ? [
            `- The proposal has parts, and the text above can leave out its HTML: \`${show} ${proposal.field}\`.`,
          ]
        : []),
      '- The code, the pages and the files that the proposal names. `panels file get <link>` opens a link.',
    ].join('\n'),
    [
      'Then do exactly one of these:',
      `- Approve it: \`panels ticket approve ${id} ${number}\`. Add \`--note "<text>"\` only if the Worker must know something for the next stage.`,
      `- Send it back: \`panels ticket send-back ${id} ${number} --message "<text>"\`. Say what is wrong and what the Worker must change.`,
      `- Move the review to someone else, with what they must look at: \`panels ticket move-review ${id} --to owner --message "<text>"\`. ` +
        `Use owner for the User, or ${supervisor.kind === 'chief' ? 'chief for The Boss' : `${supervisor.id} for the Manager`}.`,
    ].join('\n'),
  ].join('\n\n');
}
