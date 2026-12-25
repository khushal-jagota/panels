/** The Gemini key of the home, on a machine that has no Antigravity sign-in of its own. */
import type { AuthenticateRequest, InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import type { HomeSignInOnMachine } from '../../core/executor.ts';

export const GEMINI_KEY_NEEDED = 'Antigravity needs a new Gemini key at the home of Regular Staff.';
const METHOD_ID = 'gemini-api-key';

/**
 * agy takes the key as an ACP message, so no file, argument or environment variable holds it.
 * agy 1.6.4 lists the method itself, but Google's pages do not describe it.
 */
export async function gemini_key_message(
  home_sign_in: HomeSignInOnMachine,
  { authMethods }: Pick<InitializeResponse, 'authMethods'>,
): Promise<AuthenticateRequest> {
  if (!authMethods?.some(({ id }) => id === METHOD_ID))
    throw new Error('This version of Antigravity does not take a Gemini key from Regular Staff.');
  const key = await home_sign_in.secret();
  if (key === null) throw new Error(GEMINI_KEY_NEEDED);
  return { methodId: METHOD_ID, _meta: { 'api-key': key } };
}
