/** The card that a Worker designs for one proposal. It stays on that round of the Ticket. */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { StageDefinition } from '../../worker_types/contracts.ts';
import { keep_stage_designs } from '../../worker_types/stage_designs.ts';
import {
  design_of,
  has_worker_parts,
  worker_designs,
  type ProposalStructure,
} from '../logic/proposal_parts/contracts.ts';
import { problem_lines } from '../logic/proposal_parts/filing.ts';
import { read_worker_card } from '../logic/proposal_parts/settings.ts';

export function keep_worker_card(
  tx: TransactionSql,
  stage: StageDefinition,
  { card: sent, text }: { card: unknown; text: string },
): { stage: StageDefinition; are_parts_new: boolean } {
  const { structure: parts_now, design: _design, ...rest } = stage;
  const has_own_parts = has_worker_parts(stage);
  if (sent === undefined) {
    // One text without headings takes the place of a proposal in the Worker's own parts.
    if (!has_own_parts || /^===[ \t]*[\w-]+/m.test(text)) return { stage, are_parts_new: false };
    return { stage: { ...rest, design: { by: 'worker' } }, are_parts_new: true };
  }
  if (!worker_designs(stage))
    throw new PlannerError(
      'validation',
      'Not filed. The author of this Stage decides how its card looks. File the text without --card.',
    );
  const { card, problems } = read_worker_card(sent, {
    ...(parts_now && { structure: parts_now as ProposalStructure }),
    parts_are_fixed: !!parts_now && !has_own_parts,
  });
  if (problems.length)
    throw new PlannerError(
      'validation',
      `Not filed. The card is not right yet:\n${problem_lines(problems)}`,
    );
  const are_parts_new =
    card.structure !== undefined && !isDeepStrictEqual(card.structure, parts_now);
  // An old design names parts that new ones do not have.
  const look = card.design === undefined && !are_parts_new ? design_of(stage) : card.design;
  const structure = card.structure ?? parts_now;
  const designed: StageDefinition = {
    ...rest,
    ...(structure && { structure }),
    design: {
      by: 'worker',
      ...((has_own_parts || !parts_now) && { parts: 'worker' }),
      ...look,
    },
  };
  return { stage: keep_stage_designs(tx, { stages: [designed] }).stages[0]!, are_parts_new };
}
