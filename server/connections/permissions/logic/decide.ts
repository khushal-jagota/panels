/**
 * The one rule. It reads nothing, so the home and a machine with a copy give the same answer to the
 * same facts.
 */
import { message_service, WRITE_ANSWER } from '../../../shared/message_replies.ts';
import type {
  AccountState,
  PermissionSnapshot,
  ScriptCovers,
} from '../../../shared/connections.ts';
import type {
  AskedTool,
  BuiltInScript,
  ConnectionScript,
  ScriptApproval,
} from '../../contracts.ts';
import { tool_choice } from './choices.ts';
import { has_list, is_listed_read } from './built_in_scripts.ts';

export interface AccountFacts {
  service: string;
  service_name: string;
  state: AccountState;
  permissions: PermissionSnapshot;
  scripts: readonly ScriptApproval[];
}
export interface Facts {
  /** Null if the account is not connected. */
  account: AccountFacts | null;
  dangerous_mode: boolean;
}
export interface Asked {
  /** The tools with their effects, or a request outside the list of tools. */
  actions: readonly AskedTool[] | 'request';
  /** The tools are a guess, so an Allow of one of them does not count. */
  unclear?: boolean;
  input: Readonly<Record<string, unknown>>;
  script: ConnectionScript | BuiltInScript | null;
  /** The caller itself wants no more than reading. */
  only_reads?: boolean;
}
export type Decision =
  | { state: 'run' }
  | { state: 'blocked'; reason: string; signed_out?: true }
  | { state: 'ask'; tool: AskedTool | null };

const blocked = (reason: string): Decision => ({ state: 'blocked', reason });

export function decide(
  { account, dangerous_mode }: Facts,
  { actions, unclear, input, script, only_reads }: Asked,
): Decision {
  if (!account) return blocked('This account is not connected.');
  const { service, service_name } = account;
  if (account.state !== 'active')
    return {
      state: 'blocked',
      signed_out: true,
      reason: `${service_name} is signed out. Ask the User with \`panels service request ${service}\`.`,
    };
  const approval = script && approval_of(account.scripts, script);
  if (script && 'built_in' in script) {
    // The choices of the account are for agents. Only the approval counts for our own script.
    if (approval === null) return blocked(`${script.name} is not approved for ${service_name}.`);
    const named = actions === 'request' ? actions : actions.map(({ tool }) => tool);
    const { built_in } = script;
    return (approval === 'everything' && !has_list(built_in)) ||
      is_listed_read(built_in, service, named, input)
      ? { state: 'run' }
      : blocked(
          `${script.name} cannot do this with ${service_name}. It is not in its list of reads.`,
        );
  }
  const choices = (actions === 'request' ? [null] : actions).map((action) => ({
    action,
    choice: tool_choice(
      account.permissions,
      action ? { name: action.tool, effect: action.effect } : 'direct',
    ),
  }));
  const off = choices.find(({ choice }) => choice === 'off');
  if (off)
    return blocked(`${off.action!.tool} is Off for ${service_name}. Do not look for another way.`);
  const known_reads = actions !== 'request' && actions.every(({ effect }) => effect === 'read');
  if ((only_reads || approval === 'reading') && !known_reads)
    return blocked(
      `${script?.name ?? 'This caller'} can only read with ${service_name}, and this is not a known read.`,
    );
  if (message_service(service) && actions !== 'request' && actions[0]?.tool === WRITE_ANSWER)
    return { state: 'ask', tool: actions[0] };
  const asking =
    unclear && tool_choice(account.permissions, 'direct') === 'ask'
      ? { action: null }
      : choices.find(({ choice }) => choice === 'ask');
  return !asking || approval !== null || dangerous_mode
    ? { state: 'run' }
    : { state: 'ask', tool: asking.action };
}
/** What the approval covers, or null. A changed script has no approval. */
function approval_of(
  approvals: readonly ScriptApproval[],
  script: ConnectionScript | BuiltInScript,
): ScriptCovers | null {
  const found = approvals.find((approval) =>
    'built_in' in script
      ? approval.built_in && approval.script_id === script.built_in
      : !approval.built_in &&
        approval.script_id === script.script_id &&
        approval.sha256 === script.sha256,
  );
  return found?.covers ?? null;
}
