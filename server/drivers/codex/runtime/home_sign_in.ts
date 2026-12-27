import type { HomeSignInOnMachine } from '../../core/executor.ts';

/** The words for a person when only a new sign-in at the home helps. */
export const HOME_SIGN_IN_NEEDED = 'Codex needs a new sign-in.';
const PROVIDER = 'openai_chatgpt_plan';
/** Codex fails the turn when its command is late, so this is longer than any time without the home. */
const COMMAND_TIMEOUT_MS = 24 * 60 * 60_000;
/**
 * Codex runs the command again at the first request after this time. Its clock stands still while a
 * cloud computer sleeps, so this is much shorter than the 30 seconds before a sleep. An ended token
 * gets a 400 from OpenAI, and Codex asks again only after a 401.
 */
const COMMAND_INTERVAL_MS = 5_000;

/** The arguments of an app-server. With a sign-in of the home, Codex asks for it with a command. */
export function app_server_arguments(home_sign_in: HomeSignInOnMachine | undefined): string[] {
  if (home_sign_in === undefined) return ['app-server'];
  // A JSON text is a TOML text too.
  const text = (value: string) => JSON.stringify(value);
  const { command, args } = home_sign_in;
  const settings = {
    name: text('ChatGPT'),
    base_url: text('https://api.openai.com/v1'),
    wire_api: text('responses'),
    requires_openai_auth: false,
    supports_websockets: false,
    auth: `{command=${text(command)},args=[${args.map(text).join(',')}],timeout_ms=${COMMAND_TIMEOUT_MS},refresh_interval_ms=${COMMAND_INTERVAL_MS}}`,
  };
  return [
    'app-server',
    ...[
      `model_provider=${text(PROVIDER)}`,
      ...Object.entries(settings).map(
        ([name, value]) => `model_providers.${PROVIDER}.${name}=${value}`,
      ),
    ].flatMap((setting) => ['-c', setting]),
  ];
}
