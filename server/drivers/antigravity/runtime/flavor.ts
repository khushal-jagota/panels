import { ConversationAccess } from '../../../conversation/contracts.ts';
import { ensure_cli_compatible } from '../../../conversation/backends/cli_compatibility.ts';
import type { OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import { worker_process_root_environment } from '../../../worker_supervision/config.ts';
import type { AcpFlavor, AcpLaunch } from '../../acp/flavor.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { is_sign_in_error } from '../../acp/sign_in_error.ts';
import { acp_child_environment } from '../../acp/environment.ts';
import { antigravity_driver } from '../driver.ts';
import {
  AGENT_TURN_QUIET_END_MS,
  ANTIGRAVITY_SKIP_PERMISSIONS,
  PROMPT_INACTIVITY_TIMEOUT_MS,
} from './configuration.ts';
import { gemini_key_message } from './home_sign_in.ts';
import { watch_antigravity_prompt_outcome } from './turn_outcome.ts';
import {
  antigravity_background_task_description,
  antigravity_schedules_native_timer,
} from './background_work.ts';

export const ANTIGRAVITY_SIGN_IN_REQUIRED =
  'Antigravity is not signed in. Sign in to Antigravity from Regular Staff.';

export interface AntigravityLaunchOptions {
  readonly executable: string;
  readonly home: string;
  readonly worker_process_root?: string;
  readonly panels_server_url: string;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
  /** Read at each start. Undefined: agy uses its own sign-in. */
  readonly home_sign_in?: () => HomeSignInOnMachine | undefined;
}
export function antigravity_acp_launch(options: AntigravityLaunchOptions): AcpLaunch {
  return {
    argv: [options.executable, 'acp', '--gemini-dir', options.home, '--disable-telemetry'],
    environment_overrides: [
      ['GEMINI_HOME', options.home],
      ['BROWSER', 'false'],
      ['REGULAR_STAFF_SERVER_URL', options.panels_server_url],
      ...(options.worker_process_root === undefined
        ? []
        : [worker_process_root_environment(options.worker_process_root)]),
    ],
    ...(options.environment === undefined ? {} : { inherited_environment: options.environment }),
  };
}
export function antigravity_probe_environment(launch: AcpLaunch) {
  return acp_child_environment(
    launch.environment_overrides,
    { role_materials: null },
    launch.inherited_environment,
  );
}
export function antigravity_requires_sign_in(error: unknown): string | null {
  return is_sign_in_error(error) ? ANTIGRAVITY_SIGN_IN_REQUIRED : null;
}
export function create_antigravity_flavor(
  options: AntigravityLaunchOptions,
  one_shot_children: OwnedOneShotChildren,
): AcpFlavor {
  const launch = antigravity_acp_launch(options);
  return {
    label: 'Antigravity',
    background_task_description: antigravity_background_task_description,
    schedules_native_timer: antigravity_schedules_native_timer,
    async launch(start) {
      await ensure_cli_compatible(antigravity_driver.driver_kind, options.executable, {
        children: one_shot_children,
        environment: antigravity_probe_environment(launch),
      });
      return start.access === ConversationAccess.full &&
        !start.asks_first &&
        ANTIGRAVITY_SKIP_PERMISSIONS
        ? { ...launch, argv: [...launch.argv, '--dangerously-skip-permissions'] }
        : launch;
    },
    // With the flag above, no mode of the session asks.
    session_mode: ({ asks_first, mode }) => (asks_first ? mode : undefined),
    async sign_in(initialized) {
      const home_sign_in = options.home_sign_in?.();
      return home_sign_in === undefined ? null : gemini_key_message(home_sign_in, initialized);
    },
    requires_sign_in: antigravity_requires_sign_in,
    prompt_inactivity_timeout_ms: PROMPT_INACTIVITY_TIMEOUT_MS,
    agent_turn_quiet_end_ms: AGENT_TURN_QUIET_END_MS,
    watch_prompt_outcome: (session_id) =>
      watch_antigravity_prompt_outcome(options.home, session_id),
  };
}
