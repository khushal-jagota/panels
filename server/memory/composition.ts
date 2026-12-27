import { join } from 'node:path';
import { disabled_models } from '../conversation/backend_state.ts';
import { backend_executable_path } from '../conversation/snapshot/environment.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../conversation/snapshot/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { searchesConversationsOf } from '../core/authority/service.ts';
import type { Config } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import {
  create_machine_adapter_host,
  load_executor_drivers,
} from '../executor/machine/adapters.ts';
import type { MachineAdapterHost } from '../executor/machine/adapters.ts';
import { executor_paths } from '../executor/machine/configuration.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { home_machine_id } from '../machines/home.ts';
import { write_claims_card } from '../review_skips/claims.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import { AgentTokens } from './agent_tokens.ts';
import { MemoryAgents } from './agents/agents.ts';
import { Brain } from './brain/brain.ts';
import { shipped_programs, shipped_gbrain_version } from './brain/programs.ts';
import { free_ram } from './brain/ram.ts';
import { MemoryFolder } from './folder.ts';
import { Learning } from './learning/learning.ts';
import { MacSources } from './mac/home.ts';
import { Memory } from './memory.ts';
import { PINNED } from './release_files.ts';
import { MemorySearch } from './search/search.ts';
import { MemoryService } from './service.ts';
import { WorkingTextStore } from './working_text/store.ts';

export interface MemoryContext {
  readonly config: Config;
  readonly database: Database;
  readonly core: SqliteProcessConversationSystem | undefined;
  readonly backends: BackendHttpRuntime;
  readonly executor?: HomeExecutorRegistry | null;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  announce(): void;
}
export function create_memory(context: MemoryContext): Memory {
  const { backends, config, database, executor, one_shot_children } = context;
  const server_url = `http://127.0.0.1:${config.port}`;
  let adapters: Promise<MachineAdapterHost> | undefined;
  const machine = () =>
    (adapters ??= load_executor_drivers().then((drivers) =>
      create_machine_adapter_host({
        drivers,
        executor_root: executor_paths().root,
        // An agent that answers for the memory gets no Panels identity, so it uses no command.
        panels_server_url: server_url,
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
        backends.machine_catalog(database.read(home_machine_id)) ?? backends.backend_snapshots;
      // The memory runs on the first account of each agent, and its ID is the key of the agent.
      found = catalog.retained(key, key) ?? (await catalog.snapshot(key, { account_id: key }));
    } catch {
      // The machine code of the home connects some seconds after the server starts.
      return null;
    }
    const off = database.read((sql) => disabled_models(sql, key));
    const available_models = found.available_models.filter(({ model_id }) => !off.has(model_id));
    return { ...found, available_models };
  };
  const folder = new MemoryFolder(config.db_path);
  const programs = shipped_programs(folder);
  const brain = new Brain({
    folder,
    gbrain_version: shipped_gbrain_version(),
    programs,
    children: context.child_processes,
    home_environment: process.env,
    free_ram,
    activity_changed: context.announce,
  });
  const now = () => new Date();
  const working_text = new WorkingTextStore(database, now);
  const front = new MemoryService({
    folder,
    brain,
    agents: new MemoryAgents({
      backend_ids: backends.backend_ids,
      driver_of: (key) => backends.driver_of(key),
      snapshot,
      machine,
      question_folder: join(folder.root, 'empty'),
      // The learning can also change its own pages.
      tools: {
        commands: () => brain.commands(),
        use: (name, input) => brain.use_for_learning(name, input),
        skills_folder: programs?.skills ?? null,
      },
    }),
    agent_tokens: new AgentTokens(database),
    search: new MemorySearch({ refused_changed: context.announce }),
    mac: new MacSources({
      folder,
      macs: () =>
        database.read(list_machines).flatMap(({ machine_id, name }) => {
          const presence = executor?.mac_sources_presence(machine_id) ?? null;
          return presence === null ? [] : [{ machine_id, name, is_away: presence === 'away' }];
        }),
      ask: async (...request) => (await executor?.ask_mac_sources(...request)) ?? null,
    }),
    has_mac_helper: PINNED.gbrain.files.helper !== undefined,
    agents_work: () => context.core?.any_turn_runs() ?? false,
    works_without: ({ kind, id }) =>
      kind === 'ticket' &&
      database.read((sql) =>
        sql.get('SELECT 1 FROM tickets WHERE id=? AND without_memory=1', [id]),
      ) !== undefined,
    working_text: (caller, still_has) => working_text.for_agent(caller, still_has),
    reads_conversations_of: (caller, id) =>
      database.read((sql) => searchesConversationsOf(sql, caller, id)),
    save_waiting_claims: (claims) => database.write((tx) => write_claims_card(tx, claims)),
    now,
    announce: context.announce,
  });
  const learning = new Learning({
    database,
    db_path: config.db_path,
    server_url,
    one_shot_children,
    memory: front,
    working_text,
    now,
    announce: context.announce,
  });
  return new Memory(front, learning, working_text);
}
