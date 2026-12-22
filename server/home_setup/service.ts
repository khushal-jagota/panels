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
import { agent_is_ready, first_model } from './ready_agent.ts';

/** An empty model is the agent's own default. The Boss and new Managers get this agent. So does each Worker type whose own agent is not ready. */
export function choose_agent(services: AreaServices, backend_key: string, model: string): void {
  const { database, clock } = services;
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
      if (ready_card(own.employee_backend) === null)
        write_definition(tx, change_launch_defaults(type, own, defaults), clock.nowUnix());
    }
  });
  database.read(load_worker_runtime_definitions);
}
