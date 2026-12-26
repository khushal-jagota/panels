/**
 * The HTML of stage designs, beside the workflows that use it. A saved design never changes, so a
 * stage names it by its SHA-256, and a Ticket keeps its look.
 */
import { createHash } from 'node:crypto';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { StageDesign } from '../tickets/logic/proposal_parts/contracts.ts';
import { names_saved_design } from '../tickets/logic/proposal_parts/settings.ts';
import type { StageDefinition } from './contracts.ts';
import { check_stage_settings } from './store.ts';

export function read_stage_design(sql: ReadSql, sha256: string): string | null {
  return (
    sql.get<{ html: string }>('SELECT html FROM stage_designs WHERE sha256=?', [sha256])?.html ??
    null
  );
}

/** Keep the HTML of new designs, and put its name in the stage. */
export function keep_stage_designs<
  Workflow extends { readonly stages: readonly StageDefinition[] },
>(tx: TransactionSql, workflow: Workflow): Workflow {
  const stages = workflow.stages.map((stage) => {
    const design = stage.design as StageDesign | undefined;
    if (!design || !('html' in design)) return stage;
    const { html } = design;
    if (names_saved_design(html)) {
      const kept = read_stage_design(tx, html);
      if (kept === null)
        throw new PlannerError(
          'validation',
          `This Regular Staff installation does not have the design of "${stage.label}". Send its HTML file too.`,
          { stage: stage.id },
        );
      // The parts can be new, and the design still names the old ones.
      check_stage_settings(stage, { ...stage, design: { html: kept } });
      return stage;
    }
    const sha256 = createHash('sha256').update(html).digest('hex');
    tx.run('INSERT OR IGNORE INTO stage_designs VALUES(?,?)', [sha256, html]);
    return { ...stage, design: { ...design, html: sha256 } };
  });
  return { ...workflow, stages };
}

/** Remove the designs that no Worker type, Ticket, schedule or change of The Boss names. Runs when the server starts. */
export function remove_unused_stage_designs(tx: TransactionSql): void {
  tx.run(
    `DELETE FROM stage_designs WHERE NOT EXISTS (
       SELECT 1 FROM tickets WHERE instr(workflow_json,stage_designs.sha256)
       UNION ALL SELECT 1 FROM worker_types WHERE instr(definition_json,stage_designs.sha256)
       UNION ALL SELECT 1 FROM stage_versions WHERE instr(text_json,stage_designs.sha256)
       UNION ALL SELECT 1 FROM manager_schedules WHERE instr(ticket,stage_designs.sha256)
       UNION ALL SELECT 1 FROM proposal_messages
         WHERE instr(before_json,stage_designs.sha256) OR instr(after_json,stage_designs.sha256))`,
  );
}
