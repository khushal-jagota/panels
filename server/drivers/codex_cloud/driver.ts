import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { fixed_selection_transition } from '../core/selection.ts';

/** Codex works on the computers of its maker. It uses the program and the sign-in of Codex here. */
export const codex_cloud_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('codex_cloud'),
  client: {
    worker_only: true,
    label: 'Codex Cloud',
    account_name: 'ChatGPT',
    installed_by_person: {
      how: 'It uses Codex. Install Codex on {machine} and sign in there.',
      page: 'https://github.com/regularstaff/regular-staff/blob/main/docs/makers-clouds.md',
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#9db7e8',
  },
  manifest: {
    executable: { name: 'codex' },
    home: {
      environment_name: 'CODEX_HOME',
      default_path: '~/.codex',
      isolated_directory_name: 'codex',
      skills: { directory: 'skills', form: 'links' },
    },
    accounts: 'one',
    accounts_from: 'codex',
    launcher_environment_names: [],
    cli_floor: {
      minimum_version: '0.180.0',
      feature: 'cloud tasks with a model and an effort',
      version_pattern: /^codex-cli (\d+\.\d+\.\d+\S*)$/m,
    },
    status_recipe: {
      executable_name: 'codex',
      missing_binary_diagnosis: '`codex` is not installed or not on PATH.',
      identity_arguments: ['login', 'status'],
      login_command: 'codex login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Codex Cloud uses Codex. Update Codex.',
    },
  },
  home_instructions_file: 'AGENTS.md',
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
