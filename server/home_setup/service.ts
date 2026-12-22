import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { stored_catalog } from '../conversation/backend_state.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import { update_launch_defaults } from '../managers/data.ts';
import { load_worker_runtime_definitions } from '../worker_types/configuration.ts';
import { read_definitions, write_definition } from '../worker_types/store.ts';
import { change_launch_defaults, launch_defaults } from '../worker_settings/logic/preset_save.ts';
import { write_chief_launch_defaults } from '../worker_settings/service.ts';
import { read_types_with_chosen_agent, save_types_with_chosen_agent } from './data.ts';
import { agent_is_ready, first_model } from './ready_agent.ts';

/**
 * The Boss and new Managers get this agent, and so does each Worker type whose own agent is not
 * ready. An empty model is the agent's own default.
 */
export function choose_agent(services: AreaServices, backend_key: string, model: string): void {
  const { database, clock, config } = services;
  const with_chosen_agent = new Set(read_types_with_chosen_agent(config.db_path));
  const agent = require_conversation_backend_key(backend_key);
  database.write((tx) => {
    const machine = home_machine_id(tx);
    const ready_card = (key: string) => {
      const card = stored_catalog(tx, machine, require_conversation_backend_key(key));
      return card !== null && agent_is_ready(card) ? card : null;
    };
    const card = ready_card(agent);
    if (card === null) throw new PlannerError('validation', 'This agent is not ready yet.');
    const defaults = {
      employee_backend: agent,
      employee_launch_model: model || first_model(card),
      employee_launch_reasoning_effort: null,
    };
    write_chief_launch_defaults(tx, defaults);
    update_launch_defaults(tx, defaults);
    for (const type of read_definitions(tx)) {
      const own = launch_defaults(type.worker_profile);
      if (ready_card(own.employee_backend) === null) with_chosen_agent.add(type.worker_type);
      if (with_chosen_agent.has(type.worker_type))
        write_definition(tx, change_launch_defaults(type, own, defaults), clock.nowUnix());
    }
  });
  save_types_with_chosen_agent(config.db_path, [...with_chosen_agent]);
  database.read(load_worker_runtime_definitions);
}
