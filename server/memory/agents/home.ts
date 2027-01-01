/** The agents on the home machine, for one question outside a conversation. */
import { account_for_start, initial_account, list_accounts } from '../../agent_accounts/index.ts';
import { read_account } from '../../conversation/account_readings/index.ts';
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
export interface HomeAccount {
  readonly account_id: string;
  readonly name: string;
  readonly is_default: boolean;
}
export interface HomeAgents {
  machine(): Promise<MachineAdapterHost>;
  /** The agent with the models that the person left on, as this account has them. */
  snapshot(key: BackendInstanceId, account_id: string): Promise<BackendSnapshot | null>;
  /** The accounts of an agent. There is always one. */
  accounts(key: string): readonly HomeAccount[];
  /** The named account, or the default one if nobody named one or it was removed. */
  account_of(key: string, named: string | null | undefined): string;
}
export function home_agents(context: HomeAgentsContext): HomeAgents {
  const { backends, database, one_shot_children } = context;
  let adapters: Promise<MachineAdapterHost> | undefined;
  return {
    machine: () =>
      (adapters ??= load_executor_drivers().then((drivers) =>
        create_machine_adapter_host({
          drivers,
          executor_root: executor_paths().root,
          // An agent that answers here gets no Regular Staff identity, so it uses no command.
          panels_server_url: '',
          executable_path: (name) => backend_executable_path(name, process.env),
          child_processes: context.child_processes,
          one_shot_children,
          worker_supervision: create_worker_supervision_runtime({ one_shot_children }),
        }),
      )),
    accounts(key) {
      const accounts = database.read((sql) => list_accounts(sql, key));
      return accounts.length ? accounts : [{ account_id: key, name: key, is_default: true }];
    },
    account_of: (key, named) =>
      database.read((sql) => {
        const is_there = list_accounts(sql, key).some(({ account_id }) => account_id === named);
        const account_id = is_there ? named! : initial_account(sql, key);
        const start = account_for_start(sql, { program: key, account_id });
        return 'refusal' in start ? key : start.account_id;
      }),
    async snapshot(key, account_id) {
      let found: BackendSnapshot;
      if (account_id !== key) {
        // Without its login, the machine keeps no card of an added account and would look each time.
        const { snapshot: kept } = database.read((sql) =>
          read_account(sql, { machine_id: home_machine_id(sql), backend_key: key, account_id }),
        );
        if (kept === null) return null;
        found = kept;
      } else
        try {
          const catalog =
            backends.machine_catalog(database.read(home_machine_id)) ?? backends.backend_snapshots;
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
