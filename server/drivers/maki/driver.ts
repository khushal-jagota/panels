import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { openai_key } from '../core/openai_key.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const maki_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('maki'),
  client: {
    label: 'Maki',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#14856b',
  },
  manifest: {
    executable: { name: 'maki', override_environment_name: 'REGULAR_STAFF_MAKI_EXECUTABLE' },
    home: {
      environment_name: 'REGULAR_STAFF_MAKI_CONFIG_ROOT',
      default_path: '~/.config',
      isolated_directory_name: 'maki',
      skills: { directory: 'maki/skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Maki',
      old_copy: 'stays',
      files: ['maki/mcp.toml'],
      format: 'toml',
      server_paths: ['mcp'],
      env_syntax: 'dollar_brace_strict',
    },
    // The login is in `auth/` below the changed HOME.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_MAKI_EXECUTABLE'],
    reserved_environment_prefixes: ['MAKI_'],
    account_install: {
      kind: 'archive',
      version: {
        address: 'https://github.com/tontinton/maki/releases/latest/download/sha256sums.txt',
        pattern: / maki-(v[\d.]+)-/,
      },
      platforms: {
        'linux-x64': 'x86_64-unknown-linux-musl',
        'darwin-arm64': 'aarch64-apple-darwin',
      },
      archive:
        'https://github.com/tontinton/maki/releases/download/{version}/maki-{version}-{platform}.tar.gz',
      checksum: 'https://github.com/tontinton/maki/releases/download/{version}/sha256sums.txt',
      program: 'maki',
    },
    home_sign_in: openai_key,
    status_recipe: {
      executable_name: 'maki',
      missing_binary_diagnosis: 'Install Maki and put `maki` on PATH.',
      identity_arguments: null,
      login_command: 'maki auth login',
      registry_package_name: null,
      homebrew_packages: ['maki'],
      native_path_marker: '/.local/bin/maki',
      native_update_command: ['maki', 'update', '--yes'],
      manual_only_detail: 'Update Maki on the machine that runs it.',
    },
    // Maki refuses to sign in without a terminal. Its OpenAI menu offers a device code.
    sign_in: {
      kind: 'command',
      confirms_on_exit: true,
      arguments: ['auth', 'login', 'openai'],
      terminal: true,
      answers: [{ prompt: /(\d+)\. Device code login[\s\S]*?Select \[/, send: '$1' }],
      link: /https:\/\/auth\.openai\.com\/codex\/device\b/,
      code: /Enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    sign_out: { kind: 'command', arguments: ['auth', 'logout', 'openai'] },
    removal_sign_out: {
      ends: 'some_logins',
      // tontinton/maki: `maki-storage/src/paths.rs` and `auth.rs`.
      login_files: ['.local/state/maki/auth/openai.json'],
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
