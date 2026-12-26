import type { Database } from '../core/database/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { identity } from '../conversation/snapshot/identity.ts';
import type { OfferedAgent } from '../shared/cloud.ts';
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
  return (await cloud_computers(database).offers()).map(offered_card);
}
/** The card of an agent that does not work on this cloud computer. A person can still choose it. */
export async function card_from_home(
  database: Database,
  backend_key: BackendInstanceId,
): Promise<BackendSnapshot> {
  const [agent] = await cloud_computers(database).offers(backend_key);
  return agent === undefined
    ? {
        ...empty_machine_snapshot(backend_key, 'This agent has no sign-in at the home.'),
        installed: true,
        identity: identity('unauthenticated'),
      }
    : offered_card(agent);
}
const offered_card = ({ backend_key, models }: OfferedAgent): BackendSnapshot => ({
  ...empty_machine_snapshot(parse_backend_instance_id(backend_key)),
  installed: true,
  identity: identity('authenticated'),
  available_models: models.map((model) => ({
    ...{ model_id: model.model_id, display_name: model.display_name, detail: null },
    reasoning_effort_options: model.reasoning_effort_options,
    ...{ selected_variant: null, version: [], resolved_model_id: null },
  })),
  default_model_id: models[0]?.model_id ?? null,
  default_reasoning_effort: models[0]?.default_reasoning_effort ?? null,
  diagnoses: [],
  models_complete: true,
});
