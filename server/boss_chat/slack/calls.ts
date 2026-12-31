import { setTimeout as wait } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import { ANSWER_MS, LONGEST_WAIT_MS } from './configuration.ts';

const ABOUT_THE_KEY = new Set(
  `invalid_auth not_authed token_revoked token_expired account_inactive missing_scope
  not_allowed_token_type team_access_not_granted app_access_restricted no_permission`.split(/\s+/),
);
/** After these, a part of the work can have happened. */
const UNKNOWN_RESULT = new Set(
  'internal_error fatal_error service_unavailable request_timeout'.split(' '),
);
const TOO_MANY = new Set(['ratelimited', 'rate_limited']);

/** Slack answered no, and nothing happened. Each other failure has an unknown result. */
export class SlackRefusal extends Error {
  readonly about_the_key: boolean;
  readonly code: string;
  constructor(code: string) {
    super(`Slack refused: ${code}`);
    this.code = code;
    this.about_the_key = ABOUT_THE_KEY.has(code);
  }
}
export type SlackCall = (
  method: string,
  token: string,
  input: Record<string, string>,
  signal: AbortSignal,
) => Promise<Record<string, unknown>>;

/** Waits as long as Slack says if there were too many calls. */
export function slack_call(slack_address: string): SlackCall {
  return async (method, token, input, signal) => {
    for (;;) {
      const response = await fetch(new URL(method, slack_address), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: new URLSearchParams(input),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]),
      });
      const answer: unknown = await response.json().catch(() => null);
      const code = is_record(answer) && answer.ok !== true ? String(answer.error) : null;
      if (response.status === 429 || (code && TOO_MANY.has(code))) {
        const seconds = Number(response.headers.get('retry-after'));
        await wait(seconds > 0 ? seconds * 1000 : LONGEST_WAIT_MS, undefined, { signal });
        continue;
      }
      if (!response.ok || !is_record(answer) || (code && UNKNOWN_RESULT.has(code)))
        throw new Error(`Slack gave no clear answer to ${method}`);
      if (code) throw new SlackRefusal(code);
      return answer;
    }
  };
}
