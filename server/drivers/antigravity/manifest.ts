/** Antigravity's static facts. Panels runs the `agy` CLI already on PATH and installs nothing. */
import type { DriverManifest } from '../core/manifest.ts';

export const antigravity_manifest: DriverManifest = {
  executable: { name: 'agy', override_environment_name: 'PLAN_ANTIGRAVITY_EXECUTABLE' },
  home: {
    environment_name: 'GEMINI_HOME',
    default_path: '~/.gemini',
    isolated_directory_name: 'antigravity',
    // agy reads global skills from <home>/config/skills/<name>/SKILL.md.
    skills_directory: 'config/skills',
  },
  launcher_environment_names: ['PLAN_ANTIGRAVITY_EXECUTABLE'],
  status_recipe: {
    executable_name: 'agy',
    missing_binary_diagnosis: '`agy` is not installed or not on PATH.',
    identity_arguments: null,
    login_command: null,
    registry_package_name: null,
    native_path_marker: null,
    native_update_command: null,
    manual_only_detail: 'Regular Staff does not update `agy`; update this installation manually.',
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
