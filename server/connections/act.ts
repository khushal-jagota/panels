import type { AccountRow } from './accounts/data.ts';
import { DIRECT_NEEDS_OTHER_WAY } from './connector/client.ts';
import type { ConnectorClient, ConnectorOutcome } from './connector/client.ts';
import { ConnectorUnavailable } from './connector/process.ts';
import { failed, NO_ANSWER, NO_ANSWER_MESSAGE } from './contracts.ts';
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
): Promise<Acted> {
  try {
    const outcome =
      tool === null
        ? await client.direct(account.connector_service, login, input)
        : await client.run(
            account.connector_service,
            tool,
            login,
            input,
            account.mcp_address !== null,
          );
    return { result: action_result(account, outcome), outcome };
  } catch (error) {
    if (!(error instanceof ConnectorUnavailable)) throw error;
    return { result: failed(NO_ANSWER, NO_ANSWER_MESSAGE), outcome: null };
  }
}
export function action_result(
  account: Pick<ActingAccount, 'service' | 'service_name'>,
  outcome: ConnectorOutcome,
): ActionResult {
  if (outcome.ok) return { state: 'done', result: outcome.data };
  const { code, message, status, retry_after, link } = outcome;
  if (code === DIRECT_NEEDS_OTHER_WAY)
    return failed(
      code,
      `${account.service_name} does not take direct requests from an account that connects this way. Use its tools: \`panels service tools ${account.service}\`.`,
    );
  return failed(code, message, status, {
    ...(retry_after === null ? {} : { 'retry-after': retry_after }),
    ...(link === null ? {} : { link }),
  });
}
