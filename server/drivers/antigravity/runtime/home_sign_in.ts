/** The Gemini key of the home, on a machine that has no Antigravity sign-in of its own. */
import { execFile } from 'node:child_process';
import type { AuthenticateRequest, InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import type { HomeSignInOnMachine } from '../../core/executor.ts';

export const GEMINI_KEY_NEEDED = 'Antigravity needs a new Gemini key at the home of Regular Staff.';
const METHOD_ID = 'gemini-api-key';
const HOME_ANSWER_TIMEOUT_MS = 60_000;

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
  const key = await read_key(home_sign_in);
  return { methodId: METHOD_ID, _meta: { 'api-key': key } };
}
function read_key({ command, args }: HomeSignInOnMachine): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout: HOME_ANSWER_TIMEOUT_MS }, (error, stdout) => {
      if (error === null) resolve(stdout);
      // The error of Node holds the output, so it goes no further.
      else
        reject(
          new Error(
            error.killed
              ? 'The home did not give the Gemini key for Antigravity in time.'
              : GEMINI_KEY_NEEDED,
          ),
        );
    });
  });
}
