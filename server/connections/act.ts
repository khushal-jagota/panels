import { is_record } from '../core/records.ts';
import { calendar_request } from './connector/calendar.ts';
import type { AccountRow } from './accounts/data.ts';
import { DIRECT_NEEDS_OTHER_WAY } from './connector/client.ts';
import type { ConnectorClient, ConnectorOutcome } from './connector/client.ts';
import { ConnectorUnavailable } from './connector/process.ts';
import { failed, NO_ANSWER, NO_ANSWER_MESSAGE, unclear_message } from './contracts.ts';
import type { ActionResult } from './contracts.ts';

type ActingAccount = Pick<
  AccountRow,
  'service' | 'service_name' | 'connector_service' | 'mcp_address'
>;
export interface Acted {
  result: ActionResult;
  /** What the connector said. Null if it did not answer. */
  outcome: ConnectorOutcome | null;
}
/**
 * Does one action with one login, for the home and for a machine. It changes no account: only the
 * home decides what an answer says about a login.
 */
export async function act(
  client: Pick<ConnectorClient, 'run' | 'direct'>,
  account: ActingAccount,
  login: string,
  tool: string | null,
  input: Readonly<Record<string, unknown>>,
  only_reads: () => Promise<boolean>,
  home_calendar = false,
): Promise<Acted> {
  try {
    const service = account.connector_service;
    const calendar =
      home_calendar && tool && account.mcp_address === null
        ? calendar_request(service, tool, input)
        : null;
    let outcome: ConnectorOutcome;
    if (calendar) {
      outcome = await client.direct(service, login, calendar);
      // The connector wraps the reply of its proxy in the HTTP status and headers.
      if (outcome.ok) {
        if (!is_record(outcome.data) || !('data' in outcome.data))
          return { result: failed(NO_ANSWER, NO_ANSWER_MESSAGE), outcome };
        outcome = { ok: true, data: outcome.data.data };
      }
    } else
      outcome =
        tool === null
          ? await client.direct(service, login, input)
          : await client.run(service, tool, login, input, account.mcp_address !== null);
    const is_unclear = !outcome.ok && outcome.unclear && !(await only_reads());
    return { result: action_result(account, outcome, is_unclear), outcome };
  } catch (error) {
    if (!(error instanceof ConnectorUnavailable)) throw error;
    return { result: failed(NO_ANSWER, NO_ANSWER_MESSAGE), outcome: null };
  }
}
/** A change without a clear answer is not a failure, or its agent does it again. */
export function action_result(
  account: Pick<ActingAccount, 'service' | 'service_name'>,
  outcome: ConnectorOutcome,
  is_unclear: boolean,
): ActionResult {
  if (outcome.ok) return { state: 'done', result: outcome.data };
  const { code, message, status, retry_after, link } = outcome;
  if (is_unclear) return failed(NO_ANSWER, code === NO_ANSWER ? message : unclear_message(message));
  if (code === DIRECT_NEEDS_OTHER_WAY)
    return failed(
      code,
      `${account.service_name} does not take direct requests from an account that connects this way. Use its tools: \`staff service tools ${account.service}\`.`,
    );
  return failed(code, message, status, {
    ...(retry_after === null ? {} : { 'retry-after': retry_after }),
    ...(link === null ? {} : { link }),
  });
}
