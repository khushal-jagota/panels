import { account_id_for } from '../../agent_accounts/cli/names.ts';
import { CLI_COMMAND } from '../../cli/command_name.ts';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit as emit_text, send } from '../../cli/http.ts';
import { read_text } from '../../cli/input.ts';
import type { HomeSignInView, ListedSignIn } from '../contracts.ts';

const STATE_WORDS = { signed_in: 'Signed in', ended: 'Sign in again', none: 'Not signed in' };
const line = ({ state, account_label }: HomeSignInView): string =>
  [STATE_WORDS[state], ...(account_label === null ? [] : [account_label])].join('\t');

export async function run_agent_sign_in_command(inv: Invocation): Promise<CommandResult> {
  const { backend, another_account, as_json } = inv.values;
  const id =
    inv.command.path[1] === 'list'
      ? ''
      : await account_id_for(inv, String(backend), inv.values.account as string | undefined, null);
  const path = `/api/agent-sign-ins/${encodeURIComponent(id)}`;
  switch (inv.command.path[1]) {
    case 'list': {
      const answer = (await send(inv, 'GET', '/api/agent-sign-ins')) as {
        sign_ins: ListedSignIn[];
      };
      const lines = answer.sign_ins.map(
        (sign_in) =>
          `${sign_in.backend_key}${sign_in.account_name ? ' ' + sign_in.account_name : ''}\t${line(sign_in)}`,
      );
      return emit_text(answer, as_json, lines.join('\n'));
    }
    case 'start': {
      const answer = (await send(inv, 'POST', `${path}/start`, {
        json_body: { another_account },
      })) as { address: string };
      return emit_text(
        answer,
        as_json,
        `Open this link and sign in. If the last page does not open, copy its address and give it to: ${CLI_COMMAND} agent-sign-in finish ${backend}${inv.values.account ? ' --account ' + JSON.stringify(inv.values.account) : ''}\n${answer.address}`,
      );
    }
    case 'finish': {
      const return_address = await read_text(inv, { inline: 'value', label: 'address' });
      const answer = (await send(inv, 'POST', `${path}/finish`, {
        json_body: { return_address },
      })) as HomeSignInView;
      return emit_text(answer, as_json, line(answer));
    }
    case 'key': {
      const key = await read_text(inv, { inline: 'value', label: 'key' });
      const answer = (await send(inv, 'POST', `${path}/key`, {
        json_body: { key },
      })) as HomeSignInView;
      return emit_text(answer, as_json, line(answer));
    }
    default:
      await send(inv, 'DELETE', path);
      return emit_text({ state: 'none' }, as_json, 'Signed out');
  }
}
