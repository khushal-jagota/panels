import { join } from 'node:path';
import { canonical_principal } from '../agent_identity/data.ts';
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
import { MemoryAgents } from './agents/agents.ts';
import { Brain } from './brain/brain.ts';
import { memory_programs, shipped_gbrain_version } from './brain/programs.ts';
import type { BroughtPages, Talk } from './contracts.ts';
import { MemoryFolder } from './folder.ts';
import { MemorySearch } from './search/search.ts';
import { MemoryService } from './service.ts';

export interface MemoryContext {
  readonly config: Config;
  readonly database: Database;
  readonly core: SqliteProcessConversationSystem | undefined;
  readonly backends: BackendHttpRuntime;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  announce(): void;
}
export function create_memory(context: MemoryContext): MemoryService {
  const { backends, one_shot_children } = context;
  let adapters: Promise<MachineAdapterHost> | undefined;
  const machine = () =>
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
  const snapshot = async (key: BackendInstanceId): Promise<BackendSnapshot | null> => {
    let found: BackendSnapshot;
    try {
      const catalog =
        backends.machine_catalog(context.database.read(home_machine_id)) ??
        backends.backend_snapshots;
      found = catalog.retained(key) ?? (await catalog.snapshot(key));
    } catch {
      // The machine code of the home connects some seconds after the server starts.
      return null;
    }
    const off = context.database.read((sql) => disabled_models(sql, key));
    const available_models = found.available_models.filter(({ model_id }) => !off.has(model_id));
    return { ...found, available_models };
  };
  const folder = new MemoryFolder(context.config.db_path);
  return new MemoryService({
    folder,
    brain: new Brain({
      folder,
      gbrain_version: shipped_gbrain_version(),
      programs: memory_programs(),
      children: context.child_processes,
      home_environment: process.env,
      activity_changed: context.announce,
    }),
    agents: new MemoryAgents({
      backend_ids: backends.backend_ids,
      driver_of: (key) => backends.driver_of(key),
      snapshot,
      machine,
      question_folder: join(folder.root, 'empty'),
    }),
    search: new MemorySearch({ refused_changed: context.announce }),
    agents_work: () => context.core?.any_turn_runs() ?? false,
    now: () => new Date(),
    announce: context.announce,
  });
}
/** What each conversation asks when a message goes to its agent. */
export function bring_memories(context: {
  readonly database: Database;
  memory(): MemoryService | undefined;
}): (read_talk: () => Talk | null) => Promise<BroughtPages | null> {
  return async (read_talk) =>
    (await context.memory()?.bring(() => {
      const talk = read_talk();
      const caller =
        talk && context.database.read((sql) => canonical_principal(sql, talk.conversation_id));
      return talk && caller && { caller, talk };
    })) ?? null;
}
