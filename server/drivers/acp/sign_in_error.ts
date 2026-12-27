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

/** These agents can report a temporary provider failure with the login error code. */
export function is_login_refusal(error: unknown): error is RequestError {
  if (!is_sign_in_error(error)) return false;
  const refusal =
    /\b(401|403|unauthorized|forbidden|authentication (failed|required)|(?:login|sign[ -]in|credentials?|token|api key) (?:was |is )?(?:expired|revoked|refused|rejected|invalid)|(?:invalid|expired|revoked) (?:token|credentials?|api key))\b/i;
  const temporary =
    /\b(429|503|rate limit(ed)?|too many requests|service unavailable|timed? out|timeout|ECONNRESET|ETIMEDOUT|connection (lost|reset|closed)|lost connection)\b/i;
  return refusal.test(error.message) || !temporary.test(error.message);
}
