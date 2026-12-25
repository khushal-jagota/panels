import { disabled_models } from '../conversation/backend_state.ts';
import { backend_executable_path } from '../conversation/snapshot/environment.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../conversation/snapshot/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { Config } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import {
  create_machine_adapter_host,
  load_executor_drivers,
} from '../executor/machine/adapters.ts';
import type { MachineAdapterHost } from '../executor/machine/adapters.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import { ask_agent } from './agents.ts';
import type { MemoryAgentOption, MemoryChoices } from './contracts.ts';
import { full_model_id, newest_of_family } from './logic/models.ts';
import { memory_programs, shipped_gbrain_version } from './programs.ts';
import { MemoryService, type ChosenAgent } from './service.ts';

export interface MemoryRuntime {
  readonly service: MemoryService;
  /** The agents with a program on the home machine. An agent elsewhere cannot answer. */
  agents(): Promise<readonly MemoryAgentOption[]>;
}
export interface MemoryRuntimeContext {
  readonly config: Config;
  readonly database: Database;
  readonly core: SqliteProcessConversationSystem | undefined;
  readonly backends: BackendHttpRuntime;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  announce(): void;
}
export function create_memory_runtime(context: MemoryRuntimeContext): MemoryRuntime {
  const { backends, one_shot_children } = context;
  let adapters: Promise<MachineAdapterHost> | undefined;
  const adapter_host = () =>
    (adapters ??= load_executor_drivers().then((drivers) =>
      create_machine_adapter_host({
        drivers,
        // An agent that answers for the memory gets no Panels identity, so it uses no command.
        panels_server_url: `http://127.0.0.1:${context.config.port}`,
        executable_path: (name) => backend_executable_path(name, process.env),
        child_processes: context.child_processes,
        one_shot_children,
        worker_supervision: create_worker_supervision_runtime({ one_shot_children }),
      }),
    ));
  const card = async (key: BackendInstanceId): Promise<BackendSnapshot | null> => {
    const catalog =
      backends.machine_catalog(context.database.read(home_machine_id)) ??
      backends.backend_snapshots;
    const snapshot = catalog.retained(key) ?? (await catalog.snapshot(key).catch(() => null));
    if (snapshot === null) return null;
    const off = context.database.read((sql) => disabled_models(sql, key));
    const available_models = snapshot.available_models.filter(({ model_id }) => !off.has(model_id));
    return { ...snapshot, available_models };
  };
  const option = (snapshot: BackendSnapshot): MemoryAgentOption => {
    const driver = backends.driver_of(snapshot.backend_key);
    const families = driver?.manifest.memory;
    return {
      backend_key: snapshot.backend_key,
      label: driver?.client.label ?? snapshot.backend_key,
      signed_out: snapshot.identity?.status === 'unauthenticated',
      models: snapshot.available_models.map((model) => ({
        model_id: model.model_id,
        display_name: model.display_name ?? model.model_id,
      })),
      newest_small_model: newest_of_family(snapshot.available_models, families?.small_model_family),
      newest_middle_model: newest_of_family(
        snapshot.available_models,
        families?.middle_model_family,
      ),
    };
  };
  const chosen_agent = async (choices: MemoryChoices): Promise<ChosenAgent> => {
    const key = choices.backend_key;
    const snapshot = key === null ? null : await card(key);
    if (snapshot === null) throw new Error('The agent of the memory has no model list');
    const { newest_small_model, newest_middle_model } = option(snapshot);
    const small_model = choices.small_model ?? newest_small_model;
    const middle_model = choices.middle_model ?? newest_middle_model;
    if (small_model === null || middle_model === null)
      throw new Error('The memory has no model for this agent');
    const memory = backends.driver_of(snapshot.backend_key)?.manifest.memory;
    const provider = memory?.gbrain_provider;
    const host = await adapter_host();
    const driver = host.drivers.find(({ instance_id }) => instance_id === snapshot.backend_key)!;
    const named = (model_id: string) => {
      const model = snapshot.available_models.find((item) => item.model_id === model_id);
      return provider
        ? `${provider.name}:${model ? full_model_id(model) : model_id}`
        : `litellm:${model_id}`;
    };
    const home = driver.manifest.home?.environment_name;
    const home_path = home === undefined ? undefined : driver.host.environment[home];
    return {
      small_model,
      middle_model,
      gbrain_small_model: named(small_model),
      gbrain_middle_model: named(middle_model),
      small_model_takes_facts:
        memory?.small_model_takes_facts === true && small_model === newest_small_model,
      own_agent: provider
        ? {
            environment_name: provider.program_environment_name,
            argv: [driver.host.executable, ...provider.arguments],
            home: home !== undefined && home_path ? [home, home_path] : null,
          }
        : null,
    };
  };
  return {
    service: new MemoryService({
      database_path: context.config.db_path,
      gbrain_version: shipped_gbrain_version(),
      programs: memory_programs(),
      children: context.child_processes,
      home_environment: process.env,
      chosen_agent,
      ask: async (backend_key, question) => ask_agent(await adapter_host(), backend_key, question),
      agents_work: () => context.core?.any_turn_runs() ?? false,
      now: () => new Date(),
      announce: context.announce,
    }),
    async agents() {
      const cards = await Promise.all(backends.backend_ids.map(card));
      const asks_itself = ({ backend_key }: MemoryAgentOption) =>
        backends.driver_of(backend_key)?.manifest.memory?.gbrain_provider ? 0 : 1;
      // The page fills in the first agent, and GBrain itself knows how to ask some agents.
      return cards
        .flatMap((snapshot) =>
          snapshot?.installed && snapshot.available_models.length ? [option(snapshot)] : [],
        )
        .sort((a, b) => asks_itself(a) - asks_itself(b));
    },
  };
}
