import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { fixed_selection_transition } from '../core/selection.ts';

const GUIDE = 'https://github.com/regularstaff/regular-staff/blob/main/docs/makers-clouds.md';

/** Claude works on the computers of its maker. It uses the program and the sign-in of Claude here. */
export const claude_cloud_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('claude_cloud'),
  client: {
    worker_only: true,
    label: "Claude's cloud",
    account_name: 'Claude',
    installed_by_person: {
      how: 'It uses Claude Code. Install Claude Code on {machine} and sign in there.',
      page: GUIDE,
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#d9a577',
  },
  manifest: {
    executable: {
      name: 'claude',
      override_environment_name: 'REGULAR_STAFF_CLAUDE_EXECUTABLE',
      ignored_override_path: 'agent_backends/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
    },
    home: {
      environment_name: 'CLAUDE_CONFIG_DIR',
      default_path: '~/.claude',
      isolated_directory_name: 'claude',
      skills: { directory: 'skills', form: 'links' },
      leave_default_unset: true,
    },
    accounts: 'one',
    accounts_from: 'claude',
    launcher_environment_names: ['REGULAR_STAFF_CLAUDE_EXECUTABLE'],
    cli_floor: {
      minimum_version: '2.1.354',
      feature: 'messages to a cloud session from a program',
      version_pattern: /^(\d+\.\d+\.\d+\S*) \(Claude Code\)$/m,
    },
    status_recipe: {
      executable_name: 'claude',
      missing_binary_diagnosis: '`claude` is not installed or not on PATH.',
      identity_arguments: ['auth', 'status', '--json'],
      login_command: 'claude auth login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: "Claude's cloud uses Claude Code. Update Claude Code.",
    },
  },
  home_instructions_file: 'CLAUDE.md',
  capabilities: { ...ACP_CHILD_CAPABILITIES, sessions: { supportsModelSwitchInSession: false } },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: fixed_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
