import type { SchemaDataAccess, SchemaStepBody, SchemaTransaction } from './contracts.ts';

interface StoredStage {
  id?: unknown;
  label?: unknown;
  instructions?: unknown;
}
interface StoredField {
  id?: unknown;
  label?: unknown;
}
interface StoredDefinition {
  label?: unknown;
  guidance?: unknown;
  stages?: StoredStage[];
  fields?: StoredField[];
  profile?: { specialist_skill?: unknown };
}

function rename_definition(
  worker_type: string,
  raw: string,
): { json: string; skill: string | null; new_worker: boolean; proposed_tickets: boolean } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const def = parsed as StoredDefinition;
  const new_worker = worker_type === 'new_worker' && def.label === 'New Worker';
  if (new_worker) def.label = 'New Worker type';
  let stage_renamed = false;
  let field_renamed = false;
  if (Array.isArray(def.stages))
    for (const stage of def.stages)
      if (stage?.id === 'needs_proposed_tickets' && stage.label === 'Proposed Tickets') {
        stage.label = 'Proposed Workers';
        stage_renamed = true;
      }
  if (Array.isArray(def.fields))
    for (const field of def.fields)
      if (field?.id === 'proposed_tickets' && field.label === 'Proposed Tickets') {
        field.label = 'Proposed Workers';
        field_renamed = true;
      }
  if (stage_renamed) {
    if (typeof def.guidance === 'string')
      def.guidance = def.guidance.replaceAll('Proposed Tickets', 'Proposed Workers');
    if (Array.isArray(def.stages))
      for (const stage of def.stages)
        if (typeof stage?.instructions === 'string')
          stage.instructions = stage.instructions.replaceAll(
            'Proposed Tickets',
            'Proposed Workers',
          );
  }
  if (!new_worker && !stage_renamed && !field_renamed) return null;
  const skill =
    typeof def.profile?.specialist_skill === 'string' ? def.profile.specialist_skill : null;
  return { json: JSON.stringify(def), skill, new_worker, proposed_tickets: stage_renamed };
}

/** Rename default "New Worker" and "Proposed Tickets" labels and the generated owner display name while preserving User edits. */
export const worker_type_names_step: SchemaStepBody = {
  revision: 'ts_20270204_worker_type_names',
  apply(tx: SchemaTransaction, data?: SchemaDataAccess) {
    if (!data) throw new Error('worker_type_names_step requires schema data access');
    const types = new Map<string, string>();
    const skills = new Map<string, { new_worker: boolean; proposed_tickets: boolean }>();
    for (const row of data.all<{ worker_type: string; definition_json: string }>(
      'SELECT worker_type, definition_json FROM worker_types ORDER BY position, worker_type',
    )) {
      const next = rename_definition(row.worker_type, row.definition_json);
      if (!next) continue;
      types.set(row.worker_type, next.json);
      if (next.skill) {
        const flags = skills.get(next.skill) ?? { new_worker: false, proposed_tickets: false };
        flags.new_worker ||= next.new_worker;
        flags.proposed_tickets ||= next.proposed_tickets;
        skills.set(next.skill, flags);
      }
    }
    if (types.size) {
      data.text_function('worker_type_renamed_json', (id) => types.get(id) ?? '');
      tx.run(
        "UPDATE worker_types SET definition_json=worker_type_renamed_json(worker_type) WHERE worker_type_renamed_json(worker_type)<>''",
      );
    }
    const updated_skills = new Map<string, string>();
    for (const row of data.all<{ skill_name: string; source_text: string }>(
      'SELECT skill_name, source_text FROM managed_skills',
    )) {
      const flags = skills.get(row.skill_name);
      let text = row.source_text.replaceAll(
        '(display name Staff owned)',
        '(display name Worker owned)',
      );
      if (flags?.new_worker) text = text.replace(/^# New Worker(?=\r?$)/m, '# New Worker type');
      if (flags?.proposed_tickets) text = text.replaceAll('Proposed Tickets', 'Proposed Workers');
      if (text !== row.source_text) updated_skills.set(row.skill_name, text);
    }
    if (updated_skills.size) {
      data.text_function('worker_type_renamed_skill', (name) => updated_skills.get(name) ?? '');
      tx.run(
        "UPDATE managed_skills SET source_text=worker_type_renamed_skill(skill_name) WHERE worker_type_renamed_skill(skill_name)<>''",
      );
    }
  },
};
