import type { AnyAgentDriver } from './core/driver.ts';
import { default_instance_id_for_driver } from './core/identity.ts';
import { antigravity_driver } from './antigravity/driver.ts';
import { claude_driver } from './claude/driver.ts';
import { claude_cloud_driver } from './claude_cloud/driver.ts';
import { cline_driver } from './cline/driver.ts';
import { codex_driver } from './codex/driver.ts';
import { codex_cloud_driver } from './codex_cloud/driver.ts';
import { copilot_driver } from './copilot/driver.ts';
import { hermes_agent_driver } from './hermes_agent/driver.ts';
import { factory_droid_driver } from './factory_droid/driver.ts';
import { fx_driver } from './fx/driver.ts';
import { grok_build_driver } from './grok_build/driver.ts';
import { kilo_driver } from './kilo/driver.ts';
import { qoder_driver } from './qoder/driver.ts';
import { letta_driver } from './letta/driver.ts';
import { mastracode_driver } from './mastracode/driver.ts';
import { maki_driver } from './maki/driver.ts';
import { vibe_driver } from './vibe/driver.ts';
import { kimi_code_driver } from './kimi_code/driver.ts';
import { installed_acp_driver } from './installed_acp/driver.ts';
import { opencode_driver } from './opencode/driver.ts';
import { pi_driver } from './pi_coding_agent/driver.ts';
import { muse_driver } from './muse_code/driver.ts';
import { oh_my_pi_driver } from './oh_my_pi/driver.ts';

export const BUILT_IN_DRIVERS: readonly AnyAgentDriver[] = [
  codex_driver,
  claude_driver,
  antigravity_driver,
  opencode_driver,
  kilo_driver,
  qoder_driver,
  vibe_driver,
  hermes_agent_driver,
  grok_build_driver,
  copilot_driver,
  pi_driver,
  oh_my_pi_driver,
  muse_driver,
  fx_driver,
  kimi_code_driver,
  cline_driver,
  factory_droid_driver,
  letta_driver,
  mastracode_driver,
  maki_driver,
  claude_cloud_driver,
  codex_cloud_driver,
  installed_acp_driver,
];
// Downloaded conversations use the provider's export format even without a signed-in driver.
export const CHAT_EXPORTS = {
  mapping: { label: 'ChatGPT', format: 'chatgpt' },
  chat_messages: { label: 'Claude', format: 'claude-export' },
} as const;
export const LEGACY_WATCH_ACCOUNT = default_instance_id_for_driver(claude_driver.driver_kind);
export const DEFAULT_BACKEND_INSTANCE_ID = default_instance_id_for_driver(codex_driver.driver_kind);
export const DEFAULT_LAUNCH = {
  employee_backend: DEFAULT_BACKEND_INSTANCE_ID,
  employee_launch_model: '',
  employee_launch_reasoning_effort: null,
} as const;
