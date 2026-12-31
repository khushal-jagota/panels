import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const vibe_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('vibe'),
  client: {
    label: 'Mistral Vibe',
    account_name: 'Mistral',
    installed_by_person: {
      how: 'Install the CLI in a terminal on {machine}. You do not need Vibe Desktop.',
      page: 'https://docs.mistral.ai/vibe/code/cli',
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#ef6415',
  },
  manifest: {
    executable: { name: 'vibe-acp', override_environment_name: 'REGULAR_STAFF_VIBE_EXECUTABLE' },
    home: {
      environment_name: 'VIBE_HOME',
      default_path: '~/.vibe',
      isolated_directory_name: 'vibe',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Mistral Vibe',
      old_copy: 'off',
      // Vibe changes other characters, and then two servers have one name.
      switchable_names: /^[\w-]+$/,
      project_dir_files: {
        files: ['.vibe/config.toml'],
        format: 'toml',
        server_paths: ['mcp_servers'],
      },
      files: ['config.toml'],
      extra_file_globs: [{ base: 'home', pattern: 'config.d/*.toml' }],
      format: 'toml',
      server_paths: ['mcp_servers'],
      bearer_env_field: 'api_key_env',
      env_syntax: 'literal',
      list_entries: true,
    },
    // Vibe can keep its login in one keychain entry.
    accounts: 'one',
    launcher_environment_names: ['REGULAR_STAFF_VIBE_EXECUTABLE'],
    reserved_environment_prefixes: ['VIBE_'],
    // No account_install: its installer, uv, takes a package whose checksum is wrong.
    status_recipe: {
      executable_name: 'vibe-acp',
      missing_binary_diagnosis:
        'To install Mistral Vibe, run `curl -LsSf https://mistral.ai/vibe/install.sh | bash` on the machine that runs it.',
      identity_arguments: null,
      login_command: 'vibe --setup',
      registry_package_name: null,
      homebrew_packages: ['mistral-vibe'],
      python_tool: 'mistral-vibe',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Mistral Vibe on the machine that runs it.',
    },
    // vibe-acp hands the device link and code to a client that offers this method.
    sign_in: {
      kind: 'acp_delegated',
      arguments: [],
      method_id: 'browser-auth-delegated',
    },
    sign_out: { kind: 'acp', arguments: [] },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: { ...ACP_CHILD_CAPABILITIES.sessions, requiresVerifiedResume: true },
  },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: acp_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
