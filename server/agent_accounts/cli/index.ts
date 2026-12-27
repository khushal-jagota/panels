import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, send } from '../../cli/http.ts';
import { account_list_text } from './list_text.ts';

export async function run_account_command(inv: Invocation): Promise<CommandResult> {
  const list = await send(inv, 'POST', '/api/agent-accounts/refresh', { json_body: {} });
  return emit(list, inv.values.as_json, account_list_text(list));
}
