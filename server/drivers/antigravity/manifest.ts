/** Antigravity's static facts. Regular Staff runs the `agy` CLI already on PATH and installs nothing. */
import type { DriverManifest } from '../core/manifest.ts';
import { antigravity_offered_models } from './models.ts';

export const antigravity_manifest: DriverManifest = {
  executable: { name: 'agy', override_environment_name: 'REGULAR_STAFF_ANTIGRAVITY_EXECUTABLE' },
  home: {
    environment_name: 'GEMINI_HOME',
    default_path: '~/.gemini',
    isolated_directory_name: 'antigravity',
    skills: { directory: 'config/skills', form: 'links' },
    // agy reads global skills from <home>/config/skills/<name>/SKILL.md.
  },
  mcp_config: {
    program_name: 'Antigravity',
    old_copy: 'stays',
    files: ['config/mcp_config.json'],
    format: 'json',
    server_paths: ['mcpServers'],
    url_fields: ['serverUrl', 'url'],
    env_syntax: 'unproven',
    managed_gateway_field: 'authProviderType',
  },
  // Antigravity can keep its login in one keychain entry.
  accounts: 'one',
  access: {
    modes: [
      {
        id: 'default',
        label: 'Ask',
        detail: 'Asks before almost every command and file change.',
        acts: 'asks',
      },
      {
        id: 'accept-edits',
        label: 'Accept edits',
        detail: 'Changes files in its own folder. Asks before other files and commands.',
        acts: 'asks',
      },
      {
        id: 'auto',
        label: 'Auto',
        detail: 'Its own check decides which steps it asks about.',
        acts: 'asks',
      },
      { id: 'skip_permissions', label: 'Skip permissions', detail: 'No questions.', acts: 'free' },
    ],
    starts_with: 'skip_permissions',
  },
  launcher_environment_names: ['REGULAR_STAFF_ANTIGRAVITY_EXECUTABLE'],
  account_install: {
    kind: 'script',
    address: 'https://antigravity.google/cli/install.sh',
    program: '.local/bin/agy',
    needs: ['curl'],
  },
  memory: { small_model_family: 'hydrogen', middle_model_family: 'carbon' },
  status_recipe: {
    executable_name: 'agy',
    missing_binary_diagnosis: '`agy` is not installed or not on PATH.',
    identity_arguments: null,
    login_command: null,
    registry_package_name: null,
    homebrew_packages: ['antigravity-cli'],
    native_path_marker: '/.local/bin/agy',
    native_update_command: ['agy', 'update'],
    native_update_beside_active_files: true,
    manual_only_detail: 'Update this copy of Antigravity with its installer on this machine.',
  },
  // Google does not permit its Antigravity sign-in in other software, so the home keeps a Gemini
  // key: https://antigravity.google/terms and https://antigravity.google/docs/cli/authentication
  home_sign_in: {
    company: 'Google',
    page: 'https://aistudio.google.com/apikey',
    pays: 'use',
    test: {
      address: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
      key_header: 'x-goog-api-key',
      refused: [{ status: 400, says: 'API_KEY_INVALID' }],
    },
    models: antigravity_offered_models,
  },
  // agy 1.5.10 refuses ACP `authenticate` with no graphical display. `acp --login` prints a
  // Google link that returns to agy's hosted page, then reads that page's address from stdin.
  sign_in: {
    kind: 'command',
    arguments: ['acp', '--gemini-dir', '{home}', '--disable-telemetry', '--login'],
    environment: { BROWSER: 'false' },
    link: /https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?\S+/,
    paste: {
      kind: 'address',
      return_address: 'https://antigravity.google/oauth-callback',
      state_parameter: 'state',
    },
  },
  sign_out: { kind: 'acp', arguments: ['acp', '--gemini-dir', '{home}', '--disable-telemetry'] },
};
