/** The accounts that a person has at each agent program, and what Regular Staff can do with them. */
import { fetchJson } from "./api";
import { mutateJson } from "./mutate";

export type AgentAccount = { account_id: string; program: string; name: string; is_default: boolean };
export type RemovedAgentAccount = Pick<AgentAccount, "account_id" | "program" | "name">;
export type RemovalNotice = { notice_id: string; program: string; account_name: string; machine_name: string; text: string };
export type AgentAccounts = {
  accounts: AgentAccount[];
  removed_accounts: RemovedAgentAccount[];
  /** Absent from an older server. */
  removal_notices?: RemovalNotice[];
};
export type AccountUse = {
  running_agents: { title: string }[];
  managers: { title: string }[];
  open_ticket_count: number;
  schedule_count?: number;
  reviewing_agent_count: number;
  new_default_choices: { account_id: string; name: string }[];
  can_sign_out: boolean;
  /** Older servers omit it. */
  sign_out_warning?: string;
};

const ACCOUNT_NAME_MAX = 24;
/** A named account can itself be named after the sign-in address. */
export function accountEmail(label: string | null | undefined, names: readonly string[]): string | undefined {
  const email = label?.trim();
  return email?.includes("@") && names.length && !names.some(name => name.trim().toLowerCase() === email.toLowerCase())
    ? email : undefined;
}

export const SAME_NAME = "Another account has this name.";
/** What the server takes in a name, so that a person cannot type anything else. */
export const typedName = (text: string) => text.replace(/[^\p{L}\p{N} -]/gu, "").slice(0, ACCOUNT_NAME_MAX);
export const sameName = (accounts: readonly { name: string }[], name: string) =>
  accounts.some(account => account.name.toLowerCase() === name.trim().toLowerCase());
const PATH = "/api/agent-accounts";
const one = (accountId: string) => `${PATH}/${encodeURIComponent(accountId)}`;

export const readAccountUse = (accountId: string) => fetchJson<AccountUse>(`${one(accountId)}/use`);
export const addAccount = (program: string, name: string, present_name?: string) =>
  mutateJson<AgentAccount>(PATH, { method: "POST", body: { program, name, present_name } });
export const renameAccount = (accountId: string, name: string) =>
  mutateJson<AgentAccount>(one(accountId), { method: "PATCH", body: { name } });
export const makeDefaultAccount = (accountId: string) =>
  mutateJson<AgentAccount>(one(accountId), { method: "PATCH", body: { is_default: true } });
export const removeAccount = (accountId: string, newDefault: string | null) =>
  mutateJson(`${one(accountId)}/remove`, { method: "POST", body: newDefault === null ? {} : { new_default: newDefault } });
export const closeRemovalNotice = (noticeId: string) =>
  mutateJson(`${PATH}/removal-notices/${encodeURIComponent(noticeId)}/close`, { method: "POST" });

export function accountName(accounts: AgentAccounts | undefined, accountId: string): string | null {
  return [...accounts?.accounts ?? [], ...accounts?.removed_accounts ?? []].find(account => account.account_id === accountId)?.name ?? null;
}
export function removedAccount(accounts: AgentAccounts | undefined, accountId: string | null | undefined): RemovedAgentAccount | null {
  return accounts?.removed_accounts.find(account => account.account_id === accountId) ?? null;
}
export const accountWasRemoved = (name: string) => `The account "${name}" was removed.`;

function names(list: readonly string[]): string {
  return list.length <= 1 ? list[0] ?? "" : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}
const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What the removal of an account does, one paragraph for each fact that applies. */
export function removalLines(use: AccountUse): { strong?: string; text: string }[] {
  const running = use.running_agents.length;
  const schedules = use.schedule_count ?? 0;
  const users = [...use.managers.map(manager => manager.title),
    ...(use.open_ticket_count ? [counted(use.open_ticket_count, "task")] : []),
    ...(schedules ? [counted(schedules, "schedule")] : []),
    ...(use.reviewing_agent_count ? [counted(use.reviewing_agent_count, "reviewing agent")] : [])];
  const single = use.managers.length + use.open_ticket_count + schedules + use.reviewing_agent_count === 1;
  return [
    ...(running ? [{ strong: running === 1 ? "Its running agent stops at once:" : `Its ${running} running agents stop at once:`,
      text: `${names(use.running_agents.map(agent => agent.title))}.` }] : []),
    ...(users.length ? [{ text: `${names(users)} ${single ? "uses" : "use"} this account and cannot start until you choose another.` }] : []),
    { text: "Old conversations stay readable. Their text stays on the machine." },
    { text: `Its login and settings are deleted.${use.can_sign_out ? "" : " The provider can still list the login."}${use.sign_out_warning ? ` ${use.sign_out_warning}` : ""}` },
    ...(use.new_default_choices.length === 1 ? [{ text: `${use.new_default_choices[0]!.name} becomes the default.` }] : [])
  ];
}
