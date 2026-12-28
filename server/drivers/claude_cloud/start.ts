/** The web request that starts a scheduled task: https://code.claude.com/docs/en/routines */
import { is_record } from '../../core/records.ts';
import type { HomeCloudStart } from '../core/cloud_start.ts';

const ADDRESS = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]+\/fire$/;
const ANSWER_MS = 60_000;
const WHERE = 'in Settings, Connections, Keys';

function refusal(status: number, retry_after: string | null, message: string): string {
  if (status === 401 || status === 403)
    return `Claude did not accept the token of the scheduled task. Make a new token in the task and save it ${WHERE}.`;
  if (status === 404)
    return `Claude has no scheduled task at the saved address. Correct the address ${WHERE}.`;
  if (status === 429) {
    const minutes = Math.ceil(Number(retry_after) / 60);
    return `Claude permits no more starts now. Try again ${minutes > 0 ? `in ${minutes} minutes` : 'later'}.`;
  }
  return `Claude refused the start: ${message || `error ${status}`}`;
}
export const start_scheduled_task: HomeCloudStart['start'] = async (
  { address = '', token = '' },
  text,
  fetch,
) => {
  if (!ADDRESS.test(address))
    return {
      state: 'refused',
      words: `The saved address is not the Fire URL of a scheduled task. Correct it ${WHERE}.`,
    };
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(address, {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    body = await response.json().catch(() => null);
  } catch {
    // The error can name the address, so it goes nowhere.
    return { state: 'unknown' };
  }
  const { status } = response;
  if (status >= 500) return { state: 'unknown' };
  if (status >= 400) {
    const error = is_record(body) && is_record(body.error) ? body.error.message : null;
    return {
      state: 'refused',
      words: refusal(
        status,
        response.headers.get('retry-after'),
        typeof error === 'string' ? error.slice(0, 300) : '',
      ),
    };
  }
  const task = is_record(body) ? body.claude_code_session_id : null;
  return typeof task === 'string' && /^session_\w+$/.test(task)
    ? { state: 'started', task }
    : { state: 'changed' };
};
