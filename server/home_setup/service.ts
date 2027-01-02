import { require_account } from '../agent_accounts/choice.ts';
import { list_accounts } from '../agent_accounts/index.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { isDeepStrictEqual } from 'node:util';
import type { AreaServices } from '../core/authority/register.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { Package } from '../packages/contracts.ts';
import { add_package, read_package } from '../packages/service.ts';
import { stored_catalog } from '../conversation/backend_state.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import { update_launch_defaults } from '../managers/data.ts';
import { load_worker_runtime_definitions } from '../worker_types/configuration.ts';
import { read_definitions, write_definition } from '../worker_types/store.ts';
import { change_launch_defaults, launch_defaults } from '../worker_settings/logic/preset_save.ts';
import { read_chief_settings, write_chief_launch_defaults } from '../worker_settings/service.ts';
import { read_types_with_chosen_agent, save_types_with_chosen_agent } from './data.ts';
import { agent_is_ready, first_model, type AgentCard } from './ready_agent.ts';

/**
 * The Boss and new Managers get this agent, and so does each Worker type whose own agent is not
 * ready. A type that got its agent this way follows a later choice, until the person changes it.
 * An empty model is the agent's own default.
 */
export function choose_agent(
  services: AreaServices,
  backend_key: string,
  model: string,
  account_id?: string,
): void {
  const { database, clock, config } = services;
  const agent = require_conversation_backend_key(backend_key);
  const with_chosen_agent = new Set(read_types_with_chosen_agent(config.db_path));
  database.write((tx) => {
    // An agent whose install or sign-in still runs has no models yet, and starts with its default.
    const accounts = list_accounts(tx, agent);
    if (!account_id && accounts.length > 1)
      throw new PlannerError('validation', 'Choose an account for The Boss.');
    const employee_account_id = account_id ?? accounts[0]?.account_id ?? agent;
    require_account(tx, agent, employee_account_id);
    const card = ready_card(tx, agent, employee_account_id);
    const old_defaults = read_chief_settings(tx).launch_defaults;
    const defaults = {
      employee_backend: agent,
      employee_launch_model: model || (card ? first_model(card) : ''),
      employee_launch_reasoning_effort: null,
      employee_account_id,
    };
    write_chief_launch_defaults(tx, defaults);
    update_launch_defaults(tx, defaults);
    for (const type of read_definitions(tx)) {
      const own = launch_defaults(type.worker_profile);
      if (ready_card(tx, own.employee_backend, own.employee_account_id ?? null) === null)
        with_chosen_agent.add(type.worker_type);
      else if (!isDeepStrictEqual(own, old_defaults)) with_chosen_agent.delete(type.worker_type);
      if (with_chosen_agent.has(type.worker_type))
        write_definition(tx, change_launch_defaults(type, own, defaults), clock.nowUnix());
    }
  });
  save_types_with_chosen_agent(config.db_path, [...with_chosen_agent]);
  database.read(load_worker_runtime_definitions);
}
function ready_card(sql: ReadSql, key: string, account_id: string | null): AgentCard | null {
  const card = stored_catalog(
    sql,
    home_machine_id(sql),
    require_conversation_backend_key(key),
    account_id,
  );
  return card !== null && agent_is_ready(card) ? card : null;
}
/**
 * The types of a package get the agent of The Boss where their own is not ready, as all types do.
 * A package that is here already is done, but its types can still miss their mark in the note.
 */
export async function add_packages(
  services: AreaServices,
  ids: readonly string[],
  author: Principal,
): Promise<void> {
  for (const id of ids) {
    const { package: source, added_manager_id } = await read_package(services, id);
    if (added_manager_id === null)
      await add_package(services, id, author).catch(async (error: unknown) => {
        // Another window can be first.
        if ((await read_package(services, id)).added_manager_id === null) throw error;
      });
    fit_types(services, source);
  }
  services.database.read(load_worker_runtime_definitions);
}
function fit_types({ database, clock, config }: AreaServices, source: Package): void {
  const own_agent = new Map(
    source.ticket_types.map(({ definition }) => [
      definition.worker_type,
      definition.profile.default_backend,
    ]),
  );
  const with_chosen_agent = new Set(read_types_with_chosen_agent(config.db_path));
  database.write((tx) => {
    const chosen = read_chief_settings(tx).launch_defaults;
    for (const type of read_definitions(tx).filter((item) => own_agent.has(item.worker_type))) {
      const now = launch_defaults(type.worker_profile);
      const ready = ready_card(tx, now.employee_backend, now.employee_account_id ?? null) !== null;
      if (!ready) write_definition(tx, change_launch_defaults(type, now, chosen), clock.nowUnix());
      if (!ready || now.employee_backend !== own_agent.get(type.worker_type))
        with_chosen_agent.add(type.worker_type);
    }
  });
  save_types_with_chosen_agent(config.db_path, [...with_chosen_agent]);
}
