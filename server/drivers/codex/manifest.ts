import type { DriverManifest } from '../core/manifest.ts';

export const CODEX_APPROVES_FOR_ME = 'approve_for_me';

const SIGN_OUT_WARNING = 'This can also sign you out of Codex on your other computers.';

export const codex_manifest: DriverManifest = {
  executable: { name: 'codex' },
  home: {
    environment_name: 'CODEX_HOME',
    default_path: '~/.codex',
    isolated_directory_name: 'codex',
    skills: { directory: 'skills', form: 'links' },
  },
  mcp_config: {
    program_name: 'Codex',
    old_copy: 'off',
    files: ['config.toml'],
    format: 'toml',
    server_paths: ['mcp_servers'],
    project_dir_files: {
      dirs_root: 'projects',
      files: ['.codex/config.toml'],
      format: 'toml',
      server_paths: ['mcp_servers'],
    },
    headers_field: 'http_headers',
    bearer_env_field: 'bearer_token_env_var',
    header_env_field: 'env_http_headers',
    env_syntax: 'literal',
    strip_login_keys: ['oauth', 'oauth_client_secret', 'client_secret'],
  },
  // The login is in `auth.json`. The keychain option names its entry for the folder.
  accounts: 'several',
  access: {
    modes: [
      {
        id: 'ask_for_approval',
        label: 'Ask for approval',
        detail: 'Asks before it changes something outside its own folder or uses the internet.',
        acts: 'asks',
      },
      {
        id: CODEX_APPROVES_FOR_ME,
        label: 'Approve for me',
        detail: 'Its own reviewer decides. It asks you only if a step looks unsafe.',
        acts: 'asks',
      },
      { id: 'full_access', label: 'Full access', detail: 'No questions.', acts: 'free' },
    ],
    starts_with: 'full_access',
  },
  launcher_environment_names: ['OPENAI_API_KEY'],
  shared_service_arguments: ['app-server', '--managed-daemon'],
  install: { release_check: true, darwin_path_executable: true },
  account_install: { kind: 'npm', package: '@openai/codex', tells_progress: true },
  reports_compaction: true,
  memory: {
    personal_setup_target: 'codex',
    small_model_family: 'luna',
    middle_model_family: 'sol',
    // GBrain takes Sol for deep work and leaves Astra out (openai-latest.ts).
    deep_model_family: 'sol',
    works_without_other_tools: true,
    tokens_beside_question: 9_000,
  },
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
  home_sign_in: 'chatgpt',
  sign_out: { kind: 'command', arguments: ['logout'] },
  sign_out_warning: SIGN_OUT_WARNING,
  removal_sign_out: {
    ends: 'every_login',
    warning: SIGN_OUT_WARNING,
    // openai/codex: `login/src/auth/storage.rs`, and `secrets/src/local.rs` for the encrypted store.
    login_files: ['auth.json', 'secrets/codex_auth.age'],
  },
};
