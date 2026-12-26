import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { acp_selection_transition } from '../core/selection.ts';
import { NO_DRIVER_CONFIG } from '../core/driver.ts';
import type { AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { antigravity_client } from './client.ts';
import { antigravity_manifest } from './manifest.ts';

export const antigravity_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('antigravity'),
  client: antigravity_client,
  manifest: antigravity_manifest,
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: {
      ...ACP_CHILD_CAPABILITIES.sessions,
      fixesAccessAtStart: true,
      startsWithFullAccessUnlessTold: true,
    },
    // agy 1.5.14 resumes itself after an async command completes, as a live ACP probe showed.
    turns: { ...ACP_CHILD_CAPABILITIES.turns, wakesOnBackgroundCompletion: true },
  },
  plan_selection_transition: acp_selection_transition,
  config: NO_DRIVER_CONFIG,
  recorded_subagent_launches: { kind: 'completed_tool', titles: ['Run invoke_subagent'] },
  async transcript_usage(environment) {
    return (await import('./runtime/transcript_usage.ts')).antigravity_configured_transcript_usage(
      environment,
    );
  },
  async create(input, host) {
    const { create_antigravity_instance } = await import('./runtime/instance.ts');
    return create_antigravity_instance(input, host);
  },
  async executor() {
    return (await import('./executor.ts')).antigravity_executor;
  },
};
