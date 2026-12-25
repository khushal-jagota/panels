import { fileURLToPath } from 'node:url';
import { check_each_model } from '../acp/model_list.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { configuration, OpencodeIsolationRefused, sign_in_error } from './configuration.ts';
import { opencode_driver } from './driver.ts';

export const catalog: AcpCatalog = {
  driver: opencode_driver,
  launch_args: ['acp'],
  no_models: 'OpenCode offered no models. Check your provider setup with `opencode models`.',
  refusal: 'OpenCode could not read every model. Check your provider setup with `opencode models`.',
  // The picker already names OpenCode. Keep other provider names visible.
  model_name: (id, name) =>
    id.startsWith('opencode/') ? name.replace(/^OpenCode\s*\/\s*/, '') : name,
  // OpenCode only returns effort choices for the selected provider/model.
  check_models: check_each_model,
  sign_in_error,
  home_sign_in: {
    name: 'ChatGPT sign-in',
    needed: 'Sign in with ChatGPT for OpenCode at the home.',
    environment: [
      [
        'OPENCODE_CONFIG_CONTENT',
        JSON.stringify({
          plugins: [fileURLToPath(new URL('./home_sign_in_addon', import.meta.url))],
          providers: {
            openai: {
              settings: {
                // OpenCode sends no request without a key. The add-on puts the token in its place.
                apiKey: 'kept-at-the-home',
                transport: 'http',
                compaction: { type: 'summary' },
              },
            },
          },
        }),
      ],
    ],
  },
  // Keep the probe out of the user's session list. OpenCode 1.19.6 lacks session/delete.
  async environment(env) {
    return [...configuration(env), ['OPENCODE_DB', ':memory:'] as const];
  },
  // A refused isolation setup is recognized by type, before any process starts. The card shows
  // fixed guidance, never the error text, a path, a launch command or sign-in advice.
  environment_error(error) {
    return error instanceof OpencodeIsolationRefused
      ? 'OpenCode isolation is misconfigured. Check the private provider directory on this machine.'
      : null;
  },
};
