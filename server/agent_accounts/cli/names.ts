import { CLI_COMMAND } from '../../cli/command_name.ts';
/** People name an account. The server takes only its ID, so the command looks the name up first. */
import type { Invocation } from '../../cli/contracts.ts';
import { fail_validation, send } from '../../cli/http.ts';
import { scalar_text as scalar } from '../../cli/text.ts';
import { machine_name, read_accounts, signed_out_on, type NamedAccount } from './read.ts';

type Body = Record<string, any>;
/** The machine where the account must be signed in. Null when it is not known yet. */
type Place = string | null;

const LIST = { recovery: `${CLI_COMMAND} account list` };

export async function account_id_for(
  inv: Invocation,
  program: string,
  name: string,
  machine_id: Place,
): Promise<string> {
  const accounts = (await read_accounts(inv)).filter((account) => account.program === program);
  const wanted = name.trim().toLowerCase();
  // An older name can be the ID of the first account.
  const account =
    accounts.find((candidate) => candidate.name.toLowerCase() === wanted) ??
    accounts.find((candidate) => candidate.account_id.toLowerCase() === wanted);
  if (account === undefined)
    return fail_validation(
      inv,
      `${program} has no account "${name}". ${known_names(program, accounts)}`,
      LIST,
    );
  if (machine_id !== null && (await signed_out_on(inv, account, machine_id)))
    fail_validation(
      inv,
      `The ${program} account "${account.name}" is not signed in on ${await machine_name(inv, machine_id)}.`,
      LIST,
    );
  return account.account_id;
}
function known_names(program: string, accounts: readonly NamedAccount[]): string {
  return accounts.length
    ? `Its accounts: ${accounts.map(({ name }) => `"${name}"`).join(', ')}.`
    : `Regular Staff knows no account of ${program}.`;
}

/** `claude@Work/model/reasoning` becomes `claude@<account ID>/model/reasoning`. */
export async function reviewing_agent_id(
  inv: Invocation,
  agent: string,
  machine_id: Place,
): Promise<string> {
  const slash = agent.indexOf('/');
  const at = agent.indexOf('@');
  if (at < 0 || slash < at) return agent;
  const program = agent.slice(0, at);
  const account = await account_id_for(inv, program, agent.slice(at + 1, slash), machine_id);
  return `${program}@${account}${agent.slice(slash)}`;
}
function names_an_account(agent: string): boolean {
  const at = agent.indexOf('@');
  return at >= 0 && at < agent.indexOf('/');
}

type Reviewer = { holder: Body; key: string; agent: string };
/** Each place in Ticket or Worker type JSON that can hold a reviewing agent with an account. */
function reviewers_with_accounts(body: Body): Reviewer[] {
  const found: Reviewer[] = [];
  const look = (holder: unknown, key: string) => {
    if (holder === null || typeof holder !== 'object') return;
    const value = (holder as Body)[key];
    if (typeof value === 'string') {
      if (names_an_account(value)) found.push({ holder: holder as Body, key, agent: value });
    } else if (value?.kind === 'agent' && typeof value.id === 'string') look(value, 'id');
  };
  look(body, 'ceiling_holder');
  for (const stage of Object.keys(body.stage_reviewers ?? {})) look(body.stage_reviewers, stage);
  for (const stages of [body.stages, body.workflow?.stages, body.add_stages])
    for (const stage of Array.isArray(stages) ? stages : []) {
      look(stage, 'reviewer');
      for (const step of Array.isArray(stage?.after_fail) ? stage.after_fail : [])
        look(step, 'reviewer');
    }
  return found;
}
/** `machine_id` is read only if the JSON names an account. */
export async function use_reviewer_account_ids(
  inv: Invocation,
  body: Body,
  machine_id: () => Place | Promise<Place>,
): Promise<void> {
  const reviewers = reviewers_with_accounts(body);
  if (reviewers.length === 0) return;
  const place = await machine_id();
  for (const { holder, key, agent } of reviewers)
    holder[key] = await reviewing_agent_id(inv, agent, place);
}

/** What a scheduled Ticket already holds, for an edit that states only part of it. */
interface SavedChoice {
  worker_type?: string;
  employee_backend?: string;
  machine_id?: string | null;
}
/** Changes the account names in the JSON of a new or scheduled Ticket to IDs. */
export async function use_ticket_account_ids(
  inv: Invocation,
  body: Body,
  saved: () => Promise<SavedChoice> = async () => ({}),
): Promise<void> {
  const named = body.employee_account;
  const reviewers = reviewers_with_accounts(body);
  if (!('employee_account' in body) && reviewers.length === 0) return;
  if ('employee_account' in body && 'employee_account_id' in body)
    fail_validation(inv, 'use employee_account or employee_account_id, not both');
  delete body.employee_account;
  if (named === null) body.employee_account_id = null;
  else if (named !== undefined && (typeof named !== 'string' || !named.trim()))
    fail_validation(inv, 'employee_account must be the name of an account, or null');
  if (named == null && reviewers.length === 0) return;
  const before = await saved();
  const machine = body.machine_id ?? before.machine_id ?? (await home_machine_id(inv));
  if (named != null) {
    const program =
      body.employee_backend ??
      (body.worker_type === undefined ? before.employee_backend : undefined) ??
      (await worker_type_program(inv, body.worker_type));
    if (typeof program !== 'string')
      return fail_validation(inv, 'employee_account needs employee_backend or worker_type');
    body.employee_account_id = await account_id_for(inv, program, named, machine);
  }
  for (const { holder, key, agent } of reviewers)
    holder[key] = await reviewing_agent_id(inv, agent, machine);
}
export async function home_machine_id(inv: Invocation): Promise<string> {
  const { machines } = await send(inv, 'GET', '/api/machines');
  return scalar(machines.find((machine: Body) => machine.is_home).machine_id);
}
async function worker_type_program(inv: Invocation, worker_type: unknown) {
  if (typeof worker_type !== 'string') return undefined;
  const record = await send(inv, 'GET', `/api/worker-types/${encodeURIComponent(worker_type)}`);
  return record.profile?.default_backend;
}
