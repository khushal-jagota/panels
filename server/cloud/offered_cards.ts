import type { Database } from '../core/database/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type { BackendSnapshot } from '../conversation/snapshot/contracts.ts';
import { empty_machine_snapshot } from '../executor/catalog_relay.ts';
import { cloud_computers } from './bound.ts';
import { is_cloud_computer } from './data.ts';

/**
 * The agents and models that a cloud computer will have, for a computer that is not made yet. It is
 * empty until a person signed an agent in, and null for an ordinary machine.
 */
export async function offered_cards(
  database: Database,
  machine_id: string,
): Promise<BackendSnapshot[] | null> {
  if (!database.read((sql) => is_cloud_computer(sql, machine_id))) return null;
  const agents = await cloud_computers(database).offers();
  return agents.map(({ backend_key, models }) => ({
    ...empty_machine_snapshot(parse_backend_instance_id(backend_key)),
    installed: true,
    identity: {
      status: 'authenticated',
      account_label: null,
      detail: null,
      login_command: null,
    },
    available_models: models.map((model) => ({
      ...{ model_id: model.model_id, display_name: model.display_name, detail: null },
      reasoning_effort_options: model.reasoning_effort_options,
      ...{ selected_variant: null, version: [], resolved_model_id: null },
    })),
    default_model_id: models[0]?.model_id ?? null,
    default_reasoning_effort: models[0]?.default_reasoning_effort ?? null,
    diagnoses: [],
    models_complete: true,
  }));
}
