import { readFileSync } from 'node:fs';
import type { TransactionSql } from '../core/database/contracts.ts';
import { definition_from_json, definition_to_json } from './store.ts';
import { packaged_skill_names, seed_packaged_skill } from '../skills/data.ts';
import { convert_existing_skill } from './guidance.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { CHIEF_DEFAULT_AVATAR } from '../managers/logic/avatar.ts';
import { DEFAULT_LAUNCH } from '../drivers/built_in.ts';
export const SHIPPED_WORKER_TYPES_FILE = new URL('./shipped_worker_types.json', import.meta.url);
import { CHIEF_LABEL } from '../shared/identity.ts';
export { CHIEF_LABEL };
export function shipped_worker_types(): unknown[] {
  return JSON.parse(readFileSync(SHIPPED_WORKER_TYPES_FILE, 'utf8')) as unknown[];
}
const shipped_definitions = () =>
  shipped_worker_types().map((raw) => definition_from_json(JSON.stringify(raw)));
/** The skills of the shipped types come with those types, so a Regular Staff can start without both. */
export function seed_shared_skills(tx: TransactionSql): void {
  if (tx.get('SELECT 1 FROM managed_skills LIMIT 1')) return;
  const of_types = new Set(
    shipped_definitions().map((definition) => definition.worker_profile.specialist_skill),
  );
  for (const name of packaged_skill_names()) if (!of_types.has(name)) seed_packaged_skill(tx, name);
}
/** Only the creation of a Regular Staff calls this, so types that a person deleted stay deleted. */
export function seed_shipped_worker_types(tx: TransactionSql): void {
  shipped_definitions().forEach((definition, position) => {
    const source = seed_packaged_skill(tx, definition.worker_profile.specialist_skill);
    const converted = convert_existing_skill(definition, source);
    tx.run(
      'INSERT INTO worker_types (worker_type, position, definition_json, updated_at) VALUES (?, ?, ?, 0)',
      [
        converted.worker_type,
        position,
        definition_to_json({
          ...converted,
          worker_profile: {
            ...converted.worker_profile,
            default_account_id: converted.worker_profile.default_backend,
          },
        }),
      ],
    );
  });
}
export function seed_the_boss(tx: TransactionSql): void {
  if (tx.get('SELECT 1 FROM managers WHERE id=?', [CHIEF_ID]) !== undefined) return;
  tx.run(
    'INSERT INTO managers(id,title,manager_backend,manager_model,manager_reasoning_effort,created_at,updated_at,launch_configuration_is_explicit,avatar_default_character,avatar_default_eyes,colour_default,manager_account_id) VALUES (?,?,?,?,?,0,0,1,?,?,?,?)',
    [
      CHIEF_ID,
      CHIEF_LABEL,
      DEFAULT_LAUNCH.employee_backend,
      DEFAULT_LAUNCH.employee_launch_model,
      DEFAULT_LAUNCH.employee_launch_reasoning_effort,
      CHIEF_DEFAULT_AVATAR.character,
      CHIEF_DEFAULT_AVATAR.eyes,
      'colour-steel',
      DEFAULT_LAUNCH.employee_backend,
    ],
  );
}
