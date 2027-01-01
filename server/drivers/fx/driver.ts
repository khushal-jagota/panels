import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const fx_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('fx'),
  client: {
    label: 'fx',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#356bc4',
  },
  manifest: {
    executable: { name: 'fx', override_environment_name: 'REGULAR_STAFF_FX_EXECUTABLE' },
    home: {
      environment_name: 'FX_HOME',
      default_path: '~/.fx',
      isolated_directory_name: 'fx',
      // fx skips a skill that is a symbolic link, with a warning that nobody sees.
      skills: { directory: 'skills', form: 'copies' },
    },
    mcp_config: {
      program_name: 'fx',
      old_copy: 'not_loaded',
      files: ['mcp.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      bearer_env_field: 'bearer_token_env',
      header_env_field: 'header_env',
      env_syntax: 'literal',
    },
    // On a Mac, fx keeps its login in one keychain entry.
    accounts: 'one',
    launcher_environment_names: ['REGULAR_STAFF_FX_EXECUTABLE'],
    reserved_environment_prefixes: ['FX_'],
    // Another tool, a JSON viewer, has this name too.
    program_check: { arguments: ['--help'], pattern: /^\s*acp\s+.*ACP/m },
    account_install: {
      kind: 'archive',
      version: { address: 'https://releases.fx.sh/latest.txt', pattern: /^(v[\d.]+)\s*$/ },
      platforms: { 'linux-x64': 'linux-x86_64', 'darwin-arm64': 'macos-aarch64' },
      archive: 'https://releases.fx.sh/{version}/fx-{platform}.tar.gz',
      checksum: 'https://releases.fx.sh/{version}/fx-{platform}.tar.gz.sha256',
      program: 'fx',
    },
    status_recipe: {
      executable_name: 'fx',
      missing_binary_diagnosis:
        'Install the fx.sh coding agent and put `fx` on PATH or set REGULAR_STAFF_FX_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'fx login',
      registry_package_name: null,
      native_path_marker: '/.local/bin/fx',
      native_update_command: ['fx', 'upgrade'],
      manual_only_detail: 'Update fx on the machine that runs it.',
    },
    // fx has no logout command.
    sign_in: {
      kind: 'command',
      arguments: ['login', 'vercel'],
      link: /https:\/\/vercel\.com\/oauth\/device\S*/,
      code: /Code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    home_sign_in: {
      company: 'Vercel',
      page: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys%3FshowCreateKeyModal',
      pays: 'use',
      environment_name: 'AI_GATEWAY_API_KEY',
      test: {
        address: 'https://ai-gateway.vercel.sh/v1/credits',
        refused: [{ status: 401 }],
      },
      models: { 'vercel/auto': 'Auto' },
    },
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
