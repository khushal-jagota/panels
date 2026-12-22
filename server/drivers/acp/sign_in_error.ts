import { RequestError } from '@agentclientprotocol/sdk/unstable';

/** ACP keeps -32000 for a missing login. Some agents send it for other failures too. */
export function has_sign_in_code(error: unknown): error is RequestError {
  return error instanceof RequestError && error.code === -32000;
}

/** Leaves out a session that is gone, unless the same text also speaks of a login. */
export function is_sign_in_error(error: unknown): error is RequestError {
  return (
    has_sign_in_code(error) &&
    (!/\bsession\b.*\b(not found|does not exist)\b|\b(unknown|no such|missing) session\b/i.test(
      error.message,
    ) ||
      /auth|sign(ed)?[ -]?in|log(ged)?[ -]?in|token|credential/i.test(error.message))
  );
}
