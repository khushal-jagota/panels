import type { SchemaStepBody } from './contracts.ts';

export const retire_paired_step: SchemaStepBody = {
  revision: 'ts_20270208_retire_paired',
  apply(tx, data) {
    if (!data) throw new Error('retire_paired_step requires schema data access');
    // Match only the complete lines generated for the stages that are about to change.
    const skills = new Map<string, string>();
    for (const { skill_name, source_text, id, field } of data.all<{
      skill_name: string;
      source_text: string;
      id: string;
      field: string;
    }>(`SELECT skill_name, source_text, json_extract(s.value,'$.id') AS id,
              json_extract(s.value,'$.gating_field') AS field
       FROM worker_types w JOIN managed_skills ON skill_name=json_extract(w.definition_json,'$.profile.specialist_skill')
       JOIN json_each(w.definition_json,'$.stages') s
       WHERE json_extract(s.value,'$.ownership_mode')='paired'`)) {
      const line = (owner: string) => `Stage: \`${id}\`. Owner: ${owner}. Result: \`${field}\`.`;
      const before = skills.get(skill_name) ?? source_text;
      const after = before.replace(/^.*$/gm, (text) =>
        text === line('paired (saved mode)') || text === line('paired')
          ? line('worker (display name Worker owned)')
          : text,
      );
      if (after !== before) skills.set(skill_name, after);
    }
    if (skills.size) {
      data.text_function('retire_paired_skill', (name) => skills.get(name) ?? '');
      tx.run(
        "UPDATE managed_skills SET source_text=retire_paired_skill(skill_name) WHERE retire_paired_skill(skill_name)<>''",
      );
    }

    // The old paired mode ran automatically. Only user requires discussion.
    data.text_function('retire_paired', (raw) => {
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
