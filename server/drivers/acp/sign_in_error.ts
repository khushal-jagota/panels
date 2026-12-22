import { RequestError } from '@agentclientprotocol/sdk/unstable';

const AUTHENTICATION_REQUIRED = -32000;

/** ACP keeps -32000 for a missing login, but an agent can also send it for a session that is gone. */
export function is_sign_in_error(error: unknown): error is RequestError {
  return (
    error instanceof RequestError &&
    error.code === AUTHENTICATION_REQUIRED &&
    !/\bsession\b.*\b(not found|does not exist)\b|\b(unknown|no such|missing) session\b/i.test(
      error.message,
    )
  );
}
