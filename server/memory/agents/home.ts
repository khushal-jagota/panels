/** The agents on the home machine, for one question outside a conversation. */
import { disabled_models } from '../../conversation/backend_state.ts';
import { backend_executable_path } from '../../conversation/snapshot/environment.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import type { Config } from '../../core/config.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import {
  create_machine_adapter_host,
  load_executor_drivers,
} from '../../executor/machine/adapters.ts';
import type { MachineAdapterHost } from '../../executor/machine/adapters.ts';
import { executor_paths } from '../../executor/machine/configuration.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { home_machine_id } from '../../machines/home.ts';
import { create_worker_supervision_runtime } from '../../worker_supervision/composition.ts';

export interface HomeAgentsContext {
  readonly config: Config;
  readonly database: Database;
  readonly backends: BackendHttpRuntime;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
}
export interface HomeAgents {
  machine(): Promise<MachineAdapterHost>;
  /** The agent with the models that the person left on. */
  snapshot(key: BackendInstanceId): Promise<BackendSnapshot | null>;
}
export function home_agents(context: HomeAgentsContext): HomeAgents {
  const { backends, config, database, one_shot_children } = context;
  let adapters: Promise<MachineAdapterHost> | undefined;
  return {
    machine: () =>
      (adapters ??= load_executor_drivers().then((drivers) =>
        create_machine_adapter_host({
          drivers,
          executor_root: executor_paths().root,
          // An agent that answers here gets no Panels identity, so it uses no command.
          panels_server_url: `http://127.0.0.1:${config.port}`,
          executable_path: (name) => backend_executable_path(name, process.env),
          child_processes: context.child_processes,
          one_shot_children,
          worker_supervision: create_worker_supervision_runtime({ one_shot_children }),
        }),
      )),
    async snapshot(key) {
      let found: BackendSnapshot;
      try {
        const catalog =
          backends.machine_catalog(database.read(home_machine_id)) ?? backends.backend_snapshots;
        // The question runs on the first account of each agent, and its ID is the key of the agent.
        found = catalog.retained(key, key) ?? (await catalog.snapshot(key, { account_id: key }));
      } catch {
        // The machine code of the home connects some seconds after the server starts.
        return null;
      }
      const off = database.read((sql) => disabled_models(sql, key));
      const available_models = found.available_models.filter(({ model_id }) => !off.has(model_id));
      return { ...found, available_models };
    },
  };
}
