/**
 * For an add-on that an agent loads into its own process, on a machine that uses the sign-ins of
 * the home. It imports nothing of ours, because the agent runs it.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Holds the command that prints the secret, and never the secret. */
export const HOME_SIGN_IN_ENVIRONMENT_NAME = 'REGULAR_STAFF_HOME_SIGN_IN';
const LIST_MS = 10_000;

/** The newest token. It waits while the home is away and no token is good. */
export async function home_token(signal?: AbortSignal): Promise<string> {
  const [command, ...args] = JSON.parse(process.env[HOME_SIGN_IN_ENVIRONMENT_NAME]!) as string[];
  try {
    return (await promisify(execFile)(command!, args, { signal })).stdout;
  } catch {
    signal?.throwIfAborted();
    // The error of the command holds its output.
    throw new Error('The home is signed out of ChatGPT for this agent. Sign in again at the home.');
  }
}
/** The models that the ChatGPT plan allows. Null: OpenAI or the home did not answer in time. */
export async function plan_models(): Promise<ReadonlySet<string> | null> {
  const signal = AbortSignal.timeout(LIST_MS);
  try {
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: { authorization: `Bearer ${await home_token(signal)}` },
      signal,
    });
    const { models } = (await response.json()) as {
      models: { slug: string; visibility: string }[];
    };
    return new Set(models.flatMap((model) => (model.visibility === 'list' ? [model.slug] : [])));
  } catch {
    return null;
  }
}
