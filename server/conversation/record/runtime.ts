import { dirname, join } from 'node:path';
import type { Database } from '../../core/database/contracts.ts';
import type { Config } from '../../core/config.ts';
import { LIVE_HEARTBEAT_MS } from '../../live_updates/contracts.ts';
import { ConversationViewLiveOutput } from '../views/live_output.ts';
import { createConversationViewRoutes } from '../views/routes.ts';
import type { ConversationViewRuntime } from '../views/routes.ts';
import { KeptMessagePages } from '../message_pages/kept.ts';
import { ConversationMessageFiles } from './message_files.ts';
import { ConversationStore } from './data/store.ts';
import { retained_run_is_unresolved } from './data/lifecycle.ts';
import type { ConversationStoreOptions, OpenRunTurn } from './contracts.ts';

export function createConversationRuntime() {
  let runtime: ConversationViewRuntime | undefined;
  const getRuntime = (): ConversationViewRuntime => {
    if (runtime === undefined) {
      throw new Error('Conversation record runtime is not initialized');
    }
    return runtime;
  };
  return {
    getRuntime,
    routes: createConversationViewRoutes(getRuntime),
    initialize(
      database: Database,
      config: Config,
      options: ConversationStoreOptions = {},
      open_runs: ReadonlyMap<string, OpenRunTurn> = new Map(),
    ): void {
      if (runtime !== undefined) {
        throw new Error('Conversation record runtime is already initialized');
      }
      // startServer owns the canonical conversation lock before any area initializes.
      const store = new ConversationStore(database, options);
      database.write((tx) => store.reconcile_in_transaction(tx, open_runs), {
        changeSignal: 'silent',
      });
      const message_files = new ConversationMessageFiles(config.db_path);
      const message_pages = new KeptMessagePages(database, config.db_path, message_files);
      const live_tail = new ConversationViewLiveOutput(
        join(dirname(config.db_path), 'conversation-view-output'),
        (event) => message_pages.keep_new(event),
      );
      runtime = {
        message_files,
        message_pages,
        database,
        store,
        live_tail,
        sse_heartbeat_ms: LIVE_HEARTBEAT_MS,
        async runtime_facts(conversation_id) {
          // Stored requests never recreate process-local callbacks after a restart.
          const retained = database.read((sql) => retained_run_is_unresolved(sql, conversation_id));
          return { running: retained ? null : false };
        },
      };
    },
    clean_output(): void {
      getRuntime().live_tail.cleanup_stale_epochs();
    },
    bind_runtime_facts(facts: ConversationViewRuntime['runtime_facts']): void {
      getRuntime().runtime_facts = facts;
    },
    seal(): void {
      runtime?.live_tail.close_subscriptions();
    },
    async close(): Promise<void> {
      runtime?.live_tail.close_subscriptions();
      await runtime?.message_pages.close();
      await runtime?.store.finish_writes();
      runtime?.live_tail.close();
      runtime = undefined;
    },
  };
}
