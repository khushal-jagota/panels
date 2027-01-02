import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const installed_acp_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('installed_acp'),
  client: {
    label: 'Installed ACP',
    installed_by_person: {
      how: 'An administrator connects it with a settings file on {machine}.',
      page: 'https://github.com/regularstaff/regular-staff/blob/main/docs/conversations.md#connect-an-installed-acp-agent',
    },
    machine_named: true,
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#35776d',
  },
  manifest: {
    executable: { name: 'installed-acp' },
    home: {
      environment_name: 'REGULAR_STAFF_INSTALLED_ACP_HOME',
      default_path: '~/.local/share/regular-staff-agents/installed-acp',
      isolated_directory_name: 'installed-acp',
      skills: { directory: 'skills', form: 'links' },
    },
    // Regular Staff has no sign-in for a connected agent.
    accounts: 'one',
    launcher_environment_names: [],
    status_recipe: {
      executable_name: 'installed-acp',
      missing_binary_diagnosis: 'No ACP agent configured here.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Manage the backend on its machine.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: { ...ACP_CHILD_CAPABILITIES, sessions: { supportsModelSwitchInSession: false } },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: ({ current, target }) =>
    current.model === target.model && target.reasoning_effort === null
      ? { type: 'apply_on_next_turn' }
      : {
          type: 'reject',
          reason: 'The installed agent uses its own model and reasoning defaults.',
        },
  async create() {
    throw new Error('Only the execution machine can load its installed agent.');
  },
  async executor(machine_id) {
    return machine_id ? (await import('./runtime.ts')).machine_agent(machine_id) : null;
  },
};
