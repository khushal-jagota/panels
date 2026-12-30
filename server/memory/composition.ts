import { PastWork } from './learning/past_work.ts';
import { with_copy_lock } from './brain/copy.ts';
import { create_database_backup } from '../environments/backup/capture.ts';
import { applicationRootFromEnvironment } from '../core/config.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { searchesConversationsOf } from '../core/authority/service.ts';
import type { Config } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { write_claims_card } from '../review_skips/claims.ts';
import { AgentTokens } from './agent_tokens.ts';
import { MemoryAgents } from './agents/agents.ts';
import { home_agents } from './agents/home.ts';
import { Brain } from './brain/brain.ts';
import { shipped_programs, shipped_gbrain_version } from './brain/programs.ts';
import { free_ram } from './brain/ram.ts';
import { MemoryFolder } from './folder.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { Learning } from './learning/learning.ts';
import { MemoryBrowserManager } from './learning/link_browser_manager.ts';
import { create_connection_link_reader } from './learning/links.ts';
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
  readonly connections?: Pick<ConnectionOperations, 'accounts' | 'run'>;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  announce(): void;
}
export function create_memory(context: MemoryContext, question_limit: 4 | 12 = 4): Memory {
  const { backends, config, database, executor } = context;
  const { machine, snapshot } = home_agents(context);
  const folder = new MemoryFolder(config.db_path);
  const programs = shipped_programs(folder, context.announce);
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
  let wake_learning_for_browser: (() => void) | null = null;
  const browser = new MemoryBrowserManager({
    folder,
    announce: context.announce,
    on_ready: () => wake_learning_for_browser?.(),
  });
  const front = new MemoryService({
    folder,
    brain,
    browser,
    agents: new MemoryAgents(
      {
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
      },
      question_limit,
    ),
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
    working_text: (caller, conversation_id, still_has) =>
      working_text.for_agent(caller, conversation_id, still_has),
    reads_conversations_of: (caller, id) =>
      database.read((sql) => searchesConversationsOf(sql, caller, id)),
    save_waiting_claims: (claims) => database.write((tx) => write_claims_card(tx, claims)),
    now,
    announce: context.announce,
  });
  const learning = new Learning({
    database,
    db_path: config.db_path,
    memory: front,
    working_text,
    own_origin: config.trusted_ingress_canonical_origin,
    children: context.child_processes,
    browser_manager: browser,
    ...(context.connections && {
      read_with_connection: create_connection_link_reader(context.connections),
    }),
    now,
    announce: context.announce,
  });
  wake_learning_for_browser = () => learning.wake_for_browser();
  const past = new PastWork({
    database,
    memory: front,
    learning,
    announce: context.announce,
    exclusive: (work) => with_copy_lock(folder, work),
    extract: () => brain.extract_links(),
    backup: async () => {
      const { app_sha } = JSON.parse(
        readFileSync(join(applicationRootFromEnvironment(), 'manifest.json'), 'utf8'),
      );
      await brain.save_copy();
      await create_database_backup(config.db_path, config.backup_dir, app_sha, {
        fresh_memory: true,
      });
    },
  });
  return new Memory(front, learning, working_text, past);
}
