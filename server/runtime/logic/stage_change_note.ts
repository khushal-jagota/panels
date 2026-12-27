import { isDeepStrictEqual } from 'node:util';
import type { Ticket } from '../../tickets/contracts.ts';
import { stage_line } from '../../tickets/logic/rules/stage_changes.ts';
import { stage_index } from '../../tickets/logic/rules/stages.ts';
import type { StageDefinition } from '../../worker_types/contracts.ts';
import { render_stage, worker_stage } from '../../worker_types/guidance.ts';

/** What a Worker must hear about its stages, or null if it knows what still matters. */
export function stage_change_note(
  ticket: Ticket,
  known: readonly StageDefinition[],
): string | null {
  const stages = ticket.workflow.stages.map(worker_stage);
  const at = stage_index(ticket.workflow, ticket.stage);
  const passed = new Set(stages.slice(0, at).map((s) => s.id));
  const ahead = stages.slice(at);
  const known_ahead = known.filter((s) => !passed.has(s.id));
  if (isDeepStrictEqual(ahead, known_ahead)) return null;
  const old = new Map(known.map((s) => [s.id, s]));
  const texts = ahead
    .filter((s) => !isDeepStrictEqual(old.get(s.id), s))
    .map((s) => `\n${render_stage(s).join('\n\n').trimEnd()}`);
  const line = (list: readonly { id: string }[]) => list.map(({ id }) => id).join();
  if (line(ahead) === line(known_ahead)) {
    // The Worker gets a new text when its stage starts, and until then it still knows the old one.
    if (isDeepStrictEqual(old.get(ahead[0]!.id), ahead[0])) return null;
    return [
      '[Stages changed]',
      'The guidance changed, so follow the text below and not the one for the same stage in your guide.',
      ...texts,
      '[/Stages changed]',
    ].join('\n');
  }
  const removed = known_ahead.filter((s) => !ahead.some(({ id }) => id === s.id));
  return [
    '[Stages changed]',
    'The stages of this Ticket changed. [ ] marks the current stage.',
    `Now: ${stage_line(ticket.workflow, ticket.stage)}`,
    ...(removed.length
      ? [
          `Removed: ${removed.map((s) => `${s.label} (${s.id})`).join(', ')}. Do not do this work or file it.`,
        ]
      : []),
    'This line replaces the one in your guide. For each new stage, wait until the Ticket reaches it.',
    ...texts,
    '[/Stages changed]',
  ].join('\n');
}
