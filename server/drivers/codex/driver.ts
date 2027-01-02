import { NO_DRIVER_CONFIG } from '../core/driver.ts';
import type { AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { codex_client } from './client.ts';
import { codex_manifest } from './manifest.ts';
import { codex_selection_transition } from './models.ts';

export const codex_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('codex'),
  client: codex_client,
  manifest: codex_manifest,
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    sessions: {
      supportsModelSwitchInSession: true,
      providesWorkerRole: true,
      fixesAccessAtStart: true,
      startsWithFullAccessUnlessTold: true,
    },
    turns: { supportsActiveSteering: true, wakesOnBackgroundCompletion: false },
  },
  plan_selection_transition: codex_selection_transition,
  config: NO_DRIVER_CONFIG,
  recorded_subagent_launches: { kind: 'background_start', id_prefix: 'agent:' },
  async transcript_usage(environment) {
    return (await import('./runtime/transcript_usage.ts')).codex_configured_transcript_usage(
      environment,
    );
  },
  async create(input, host) {
    const { create_codex_instance } = await import('./runtime/instance.ts');
    return create_codex_instance(input, host);
  },
  async saved_paths() {
    return (await import('./saved_paths.ts')).codex_saved_paths;
  },
  async executor() {
    return (await import('./executor.ts')).codex_executor;
  },
};
