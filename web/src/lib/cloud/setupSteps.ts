import type { CloudAccount, ConnectionAccount } from "../../../../server/shared/connections";
import { cloudAccount, CLOUD_SELLER, type Drivers } from "./words";

/** The sign-in or the key that the home keeps for one agent (server/agent_sign_ins/contracts.ts). */
export type AgentSignIn = {
  backend_key: string; account_id?: string; account_name?: string | null; /** All agents that use this one key. */ agents: readonly string[]; kind: "address" | "key"; state: "signed_in" | "ended" | "none"; account_label: string | null; task_count: number;
  company: string; page: string | null; pays: "plan" | "plan_first" | "use" | null; /** In seconds. */ ends_at: number | null;
  /** Why nobody can sign in now, in words for a person. */ problem?: string | null;
};
export type SetupFacts = { accounts: readonly ConnectionAccount[]; cloudAccounts: readonly CloudAccount[]; signIns: readonly AgentSignIn[]; drivers: Drivers };

export type SetupStep = {
  key: string;
  name: string;
  does: string;
  icon: string;
  done: boolean;
  /** Who is signed in, or who was before the sign-in ended. */
  account: string | null;
} & (
  /** The person types a code on the page of the service. */
  | { kind: "code"; account_id: string | null; email: boolean }
  /** The person signs in on the page of the agent, and brings back the address of its last page. */
  | { kind: "address"; /** What the person signs in with. An agent can have another name. */ company: string; problem: string | null }
  /** The person makes a key at `page` and pastes it. */
  | ({ kind: "key" } & Pick<AgentSignIn, "company" | "page" | "pays">)
);

const CODE_HOST = "github";
/** The steps of the one setup. The code comes first for a person who has it already. */
export function setupSteps(agent: string, facts: SetupFacts): SetupStep[] {
  const connected = (accounts: readonly (ConnectionAccount | CloudAccount)[], service: string, name: string, does: string, icon: string): SetupStep => {
    const own = accounts.filter(account => account.service === service);
    const account = own.find(({ state }) => state === "active") ?? own[0];
    return { key: service, name, does, icon, kind: "code", email: service === CLOUD_SELLER.key, done: account?.state === "active",
      account: account?.name ?? null, account_id: account?.account_id ?? null };
  };
  const computers = connected(facts.cloudAccounts, CLOUD_SELLER.key, CLOUD_SELLER.name, "Runs the computers", CLOUD_SELLER.icon);
  const code = connected(facts.accounts, CODE_HOST, "GitHub", "Holds the code", CODE_HOST);
  const signIn = facts.signIns.find(item => (item.account_id ?? item.backend_key) === agent);
  const work: SetupStep = { key: agent, ...cloudAccount(agent, facts.drivers, signIn), does: "Does the work", done: signIn?.state === "signed_in", account: signIn?.account_label ?? null,
    ...(signIn?.kind === "key" ? { kind: "key", company: signIn.company, page: signIn.page, pays: signIn.pays } : { kind: "address", company: signIn?.company ?? "", problem: signIn?.problem ?? null }) };
  return [...(code.done ? [code, computers] : [computers, code]), work];
}

/** The agent of the one setup, when no task names one: the one that is signed in, or first one that needs no key. */
export function cloudAgent({ signIns }: SetupFacts): string | null {
  const choice = (signIns.find(({ state }) => state === "signed_in") ?? signIns.find(({ kind }) => kind === "address") ?? signIns[0]);
  return choice?.account_id ?? choice?.backend_key ?? null;
}

/** An address that Regular Staff already has. The person can change it. */
export function knownEmail({ accounts, cloudAccounts, signIns }: SetupFacts): string {
  return [...cloudAccounts.map(({ name }) => name), ...accounts.map(({ name }) => name), ...signIns.map(item => item.account_label)].find(name => name?.includes("@")) ?? "";
}

export type LastPage = "right" | "not_approved" | "wrong";
/** What a person pasted, judged by the address that the sign-in page was told to end on. */
export function lastPage(pasted: string, signInPage: string): LastPage {
  if (!URL.canParse(pasted)) return "wrong";
  const given = new URL(pasted);
  const expected = new URL(signInPage).searchParams.get("redirect_uri");
  if (expected !== null && given.origin + given.pathname !== expected.split("?")[0]) return "wrong";
  if (given.searchParams.has("error")) return "not_approved";
  return given.searchParams.has("code") ? "right" : "wrong";
}
