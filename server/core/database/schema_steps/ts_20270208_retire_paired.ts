import type { SchemaStepBody } from './contracts.ts';

export const retire_paired_step: SchemaStepBody = {
  revision: 'ts_20270208_retire_paired',
  apply(tx, data) {
    // The old paired mode ran automatically. Only user requires discussion.
    data!.text_function('retire_paired', (raw) => {
      const workflow = JSON.parse(raw);
      for (const stage of workflow.stages) {
        if (stage.ownership_mode === 'paired') stage.ownership_mode = 'worker';
      }
      return JSON.stringify(workflow);
    });
    for (const [table, column] of [
      ['worker_types', 'definition_json'],
      ['tickets', 'workflow_json'],
    ]) {
      tx.run(`UPDATE ${table} SET ${column}=retire_paired(${column})
        WHERE EXISTS (SELECT 1 FROM json_each(${column}, '$.stages')
          WHERE json_extract(value, '$.ownership_mode')='paired')`);
    }
  },
};
