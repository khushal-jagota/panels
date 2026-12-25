import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { HomeSignInOnMachine } from '../../core/executor.ts';

/** The words for a person when only a new key at the home helps. */
export const HOME_KEY_NEEDED =
  'Claude needs a new key. Save it at the home with `panels agent-sign-in key claude`.';

/** Claude ends the command after 10 minutes and tries it two more times. */
const HOME_DID_NOT_ANSWER = 'The home did not answer for its Claude key. Try again when it is on.';
export const refused_key_words = ({ state }: HomeSignInOnMachine): string =>
  state === 'unknown' ? HOME_DID_NOT_ANSWER : HOME_KEY_NEEDED;

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * With a key of the home, Claude asks for it with a command. So no variable holds the key, and the
 * tools of Claude do not inherit it.
 */
export const claude_key_settings = (
  home_sign_in: HomeSignInOnMachine | undefined,
): Pick<Options, 'settings'> =>
  home_sign_in === undefined
    ? {}
    : {
        settings: {
          apiKeyHelper: [home_sign_in.command, ...home_sign_in.args].map(quoted).join(' '),
        },
      };
