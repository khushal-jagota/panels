import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const grok_build_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('grok_build'),
  client: {
    label: 'Grok Build',
    account_name: 'xAI',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#a1a1aa',
  },
  manifest: {
    executable: { name: 'grok', override_environment_name: 'REGULAR_STAFF_GROK_EXECUTABLE' },
    home: {
      environment_name: 'GROK_HOME',
      default_path: '~/.grok',
      isolated_directory_name: 'grok',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Grok Build',
      old_copy: 'tools_refused',
      project_dir_files: {
        files: ['.grok/config.toml'],
        format: 'toml',
        server_paths: ['mcp_servers'],
      },
      borrowed_files: {
        files: ['.claude.json', '.cursor/mcp.json'],
        format: 'json',
        server_paths: ['mcpServers'],
      },
      files: ['config.toml'],
      format: 'toml',
      server_paths: ['mcp_servers'],
      env_syntax: 'dollar_brace',
    },
    // The login is in `auth.json`.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_GROK_EXECUTABLE'],
    reserved_environment_prefixes: ['GROK_'],
    cli_floor: {
      minimum_version: '2.0.0',
      feature: 'the unified CLI (grok --version must show [unified])',
      version_pattern: /^grok (\d+\.\d+\.\d+) .*\[unified\]$/,
    },
    // The unified line. The npm package and x.ai/cli/install.sh carry the older one.
    account_install: {
      kind: 'script',
      address: 'https://x.ai/cli/unified/install.sh',
      program: '.local/bin/grok',
      vendor_path: '.grok/bin/grok',
      needs: ['curl'],
    },
    status_recipe: {
      executable_name: 'grok',
      missing_binary_diagnosis:
        'Install the unified Grok Build CLI and put `grok` on PATH or set REGULAR_STAFF_GROK_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'grok login',
      registry_package_name: null,
      // `~/.grok/bin/grok` is a link to a file with a version in its name.
      native_path_marker: ['/.grok/bin/grok', '/.grok/downloads/'],
      native_update_command: ['grok', 'update'],
      manual_only_detail: 'Update Grok Build on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      arguments: ['login', '--device-auth'],
      // The unified CLI, the only one this driver runs, puts everything in the link.
      link: /https:\/\/cursor\.com\/api\/auth\/login\?\S+/,
    },
    sign_out: { kind: 'command', arguments: ['logout'] },
    removal_sign_out: {
      // Nobody proved that xAI ends the login too.
      ends: 'some_logins',
      login_files: ['auth.json'],
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: ACP_CHILD_CAPABILITIES,
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: acp_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
