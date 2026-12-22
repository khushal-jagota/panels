/** Codex's static facts. */
import type { DriverManifest } from '../core/manifest.ts';

export const codex_manifest: DriverManifest = {
  executable: { name: 'codex' },
  home: {
    environment_name: 'CODEX_HOME',
    default_path: '~/.codex',
    isolated_directory_name: 'codex',
  },
  launcher_environment_names: ['OPENAI_API_KEY'],
  install: { release_check: true, darwin_path_executable: true },
  account_install: { kind: 'npm', package: '@openai/codex' },
  read_only_prompt_arguments: [
    'exec',
    // The operating system sandbox refuses every write, whatever the model runs.
    '--sandbox',
    'read-only',
    // No user configuration or rules: no MCP server, and no command allowed past the sandbox.
    '--ignore-user-config',
    '--ignore-rules',
    '--ephemeral',
    '--color',
    'never',
    '-',
  ],
  status_recipe: {
    executable_name: 'codex',
    missing_binary_diagnosis: '`codex` is not installed or not on PATH.',
    identity_arguments: ['login', 'status'],
    login_command: 'codex login',
    registry_package_name: '@openai/codex',
    homebrew_packages: ['codex'],
    native_path_marker: '/.codex/packages/standalone/',
    native_update_command: ['codex', 'update'],
    native_update_beside_active_files: true,
    manual_only_detail: 'Update this copy of Codex with its installer on this machine.',
  },
  // Codex signs in through its app-server's device code (runtime/login_session.ts).
  sign_out: { kind: 'command', arguments: ['logout'] },
};
