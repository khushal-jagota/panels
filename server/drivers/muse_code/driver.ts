import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { turn_scoped_selection_transition } from '../core/selection.ts';

export const muse_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('muse_code'),
  client: {
    label: 'Muse Code',
    account_name: 'Muse',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#3267db',
  },
  manifest: {
    executable: { name: 'muse', override_environment_name: 'REGULAR_STAFF_MUSE_EXECUTABLE' },
    // Muse resolves its own directory below the XDG configuration root.
    home: {
      environment_name: 'REGULAR_STAFF_MUSE_CONFIG_ROOT',
      default_path: '~/.config',
      isolated_directory_name: 'muse',
      skills: { directory: 'muse/skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Muse Code',
      old_copy: 'stays',
      files: ['muse/settings.json'],
      format: 'json',
      server_paths: ['mcp_servers'],
      env_syntax: 'dollar_brace',
    },
    // On a Mac, Muse keeps its login in one keychain entry.
    accounts: 'one',
    access: {
      modes: { detail: 'It always asks.', acts: 'asks' },
    },
    launcher_environment_names: ['REGULAR_STAFF_MUSE_EXECUTABLE', 'MUSE_AUTH_PATH'],
    reserved_environment_prefixes: ['MUSE_'],
    account_install: {
      kind: 'script',
      address: 'https://dev.meta.ai/install.sh',
      environment: { MUSE_NO_MODIFY_PATH: '1' },
      program: '.local/bin/muse',
      needs: ['curl'],
    },
    status_recipe: {
      executable_name: 'muse',
      missing_binary_diagnosis:
        'Install Muse Code and put `muse` on PATH or set REGULAR_STAFF_MUSE_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'muse login',
      registry_package_name: null,
      native_path_marker: '/.local/bin/muse',
      native_update_command: ['/usr/bin/env', 'MUSE_LAUNCHER_INSTALL=1', 'muse'],
      manual_only_detail: 'Update Muse Code on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      arguments: ['login'],
      confirms_on_exit: true,
      link: /https:\/\/auth\.meta\.com\/oauth\/device\/\S*/,
      code: /confirm this code matches:\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/i,
    },
    sign_out: { kind: 'command', arguments: ['logout'] },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    sessions: { supportsModelSwitchInSession: true, requiresVerifiedResume: true },
    turns: {
      supportsActiveSteering: false,
      requiresCancellationResult: true,
      wakesOnBackgroundCompletion: false,
    },
  },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: turn_scoped_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
