import type { CloudComputerRow, CloudProblem, CloudView } from "../../../../server/shared/cloud";
import type { KeptWorkView } from "../../../../server/machines/contracts";
import type { DriverPresentation } from "../drivers/contracts";
import type { MachineStatus } from "../ticketMachines";
import type { AgentSignIn } from "./setupSteps";
import { backendLabel, driverFor } from "../drivers/presentation";

export type Drivers = readonly DriverPresentation[] | undefined;

/** The company that runs the computers. Its key is the service of its account, and the `account` of a problem with its sign-in. */
export const CLOUD_SELLER = { key: "fly_cloud", name: "Fly.io", icon: "fly" } as const;
/** The mark of an account in the list of services, where the agent has another mark. */
const ACCOUNT_ICONS: Readonly<Record<string, string>> = { ChatGPT: "openai", OpenAI: "openai" };
const isShared = (signIn: AgentSignIn | undefined): signIn is AgentSignIn => signIn !== undefined && signIn.agents.length > 1;
/** One row for each sign-in or key that the home has, also when several agents use it. */
export const ownSignIns = (signIns: readonly AgentSignIn[]): AgentSignIn[] =>
  signIns.filter(({ state, backend_key, account_id, agents }) => state !== "none" && agents[0] === (account_id ?? backend_key));
/** What a person signs in to: the company of the computers, or the account that the agent itself names. A key of several agents has the name of its company. */
export function cloudAccount(key: string, drivers: Drivers, signIn?: AgentSignIn): { name: string; icon: string } {
  if (key === CLOUD_SELLER.key) return CLOUD_SELLER;
  if (signIn?.account_name) return { name: `${backendLabel(signIn.backend_key, drivers)} ${signIn.account_name}`, icon: signIn.backend_key };
  if (isShared(signIn)) return { name: `${signIn.company} key`, icon: ACCOUNT_ICONS[signIn.company] ?? key };
  const name = driverFor(key, drivers)?.account_name ?? backendLabel(key, drivers);
  return { name, icon: ACCOUNT_ICONS[name] ?? key };
}

export type CloudStatusLine = {
  words: string;
  /** Set while it runs: the start of its clock. */
  since_ms: number | null;
};
/** Null while the agent works, because the conversation has its own words for that. */
export function cloudStatusLine(cloud: CloudView | null | undefined): CloudStatusLine | null {
  const still = (words: string) => ({ words, since_ms: null });
  switch (cloud?.state) {
    case "waits_for_setup": return still("Waits for the cloud setup");
    case "starting": return { words: "Starting a cloud computer", since_ms: cloud.since_ms };
    case "waking": return { words: "Waking the cloud computer", since_ms: cloud.since_ms };
    case "asleep": return still("Asleep");
    case "waits_for_computer": return still("Waits for a free cloud computer");
    case "stopped": return still("Stopped");
    default: return null;
  }
}

/** The health of the machine arrives in a read of its own, which can be older than the cloud view. */
export function healthIsBehind(cloud: CloudView | null | undefined, health: Pick<MachineStatus, "presence" | "last_contact_at_ms"> | undefined): boolean {
  if (cloud?.state !== "working" || health?.presence === "present") return false;
  // These two can also be newer than the view, and then the page must say so.
  return (health?.presence !== "not_heard_from" && health?.presence !== "refused") || (health.last_contact_at_ms ?? 0) < cloud.since_ms;
}
/** Goes on with "Starting" or "Waking" until the health of the same machine is as new as the cloud view. */
export function cloudLineReader(): (machineId: string | undefined, cloud: CloudView | null | undefined, behind: boolean) => CloudStatusLine | null {
  let running: { machineId: string | undefined; line: CloudStatusLine } | null = null;
  return (machineId, cloud, behind) => {
    if (behind) return running?.machineId === machineId ? running!.line : null;
    const line = cloudStatusLine(cloud);
    running = line?.since_ms == null ? null : { machineId, line };
    return line;
  };
}

/** Who has the computer, as a person calls it in a sentence. */
export type CloudOwnerKind = "ticket" | "manager";
/** A step that only opens a page. */
export type CloudLink = "open_billing" | "see_computers" | "change_plan";
export type CloudAct = "sign_in" | "try_again" | "start_new" | "delete_with_work" | "ask_to_push";
export type CloudStep = CloudLink | CloudAct;
export type CloudProblemWords = {
  /** Neutral: nothing is broken, and no person must act. */
  tone: "red" | "neutral";
  line: string;
  body: string;
  work: { kept: readonly KeptWorkView[]; count: number } | null;
  steps: readonly { step: CloudStep; label: string; variant: "primary" | "secondary" | "ghost" }[];
};
const DELETE_WITH_WORK = { step: "delete_with_work", label: "Delete it with the work…", variant: "ghost" } as const;
/** `isDone`: the task ended, so its computer can go. The home keeps the computer of open work. */
export function cloudProblemWords(problem: CloudProblem, owner: CloudOwnerKind, drivers: Drivers, signIn?: AgentSignIn, isDone = false): CloudProblemWords {
  const isKey = signIn?.kind === "key";
  const noun = owner === "ticket" ? "task" : "Manager";
  const seller = CLOUD_SELLER.name;
  switch (problem.kind) {
    case "sign_in": return { tone: "red", line: isKey ? needsKeyLine(cloudAccount(problem.account, drivers, signIn).name, signIn) : `${cloudAccount(problem.account, drivers, signIn).name} needs a new sign-in.`, body: `The ${noun} goes on by itself after that. Nothing is lost.`, work: null,
      steps: [{ step: "sign_in", label: isKey ? "Use a new key" : "Sign in again", variant: "primary" }] };
    case "payment": return { tone: "red", line: `${seller} stopped the computer. It needs a payment.`, body: `Nothing is lost. The ${noun} goes on after you pay.`, work: null,
      steps: [{ step: "try_again", label: "Try again", variant: "secondary" }, { step: "open_billing", label: `Open billing at ${seller} ↗`, variant: "primary" }] };
    case "plan_full": return { tone: "neutral", line: `All cloud computers of your ${seller} plan are in use.`, body: `This ${noun} starts by itself when one is free.`, work: null,
      steps: [{ step: "see_computers", label: "See the computers", variant: "secondary" }, { step: "change_plan", label: "Change the plan ↗", variant: "secondary" }] };
    case "lost": return { tone: "red", line: "The cloud computer is lost.", body: "Pushed work and the conversation are safe. Work that was not pushed is gone.", work: null,
      steps: [{ step: "start_new", label: "Start on a new computer", variant: "primary" }] };
    case "setup_failed": return { tone: "red", line: `This ${noun} couldn’t start.`, body: problem.reason, work: null,
      steps: [...(isDone ? [DELETE_WITH_WORK] : []), { step: "try_again", label: "Restart and retry", variant: "secondary" }] };
    case "work_not_pushed": return { tone: "neutral", line: "The cloud computer stays. It holds unsaved work.", body: "This work is only there:", work: problem,
      steps: [DELETE_WITH_WORK, { step: "ask_to_push", label: `Ask the ${owner === "ticket" ? "Worker" : "Manager"} to push it`, variant: "primary" }] };
  }
}

/** What one computer does now, on the page with all of them. */
export function cloudComputerState({ state, problem }: Pick<CloudComputerRow, "state" | "problem">, waitsForReview: boolean): string {
  switch (state) {
    case "starting": return "Starting";
    case "working": return "Working";
    case "waking": return "Waking";
    case "asleep": return problem?.kind === "work_not_pushed" ? "Asleep, holds unsaved work" : waitsForReview ? "Asleep, waits for your review" : "Asleep";
    default: return cloudStatusLine({ state, since_ms: 0, problem })?.words ?? "Stopped";
  }
}
export function cloudComputersLine(computers: readonly Pick<CloudComputerRow, "state">[]): string {
  // A task that waits has no computer yet.
  const made = computers.filter(({ state }) => state !== "waits_for_setup" && state !== "waits_for_computer");
  const working = made.filter(({ state }) => state === "starting" || state === "working" || state === "waking").length;
  const asleep = made.length - working;
  return [working && `${working} working`, asleep && `${asleep} asleep`].filter(Boolean).join(", ") || "Starts one for each task";
}
/** What a person must know before a signed-out account of the seller goes. */
export function lostComputersWarning(count: number): string {
  const one = count === 1;
  return `Regular Staff can no longer reach or delete the ${one ? "cloud computer" : `${count} cloud computers`} of this account. ${one ? "It stays" : "They stay"} at ${CLOUD_SELLER.name} and can cost money. Work that is not pushed stays on ${one ? "it" : "them"}. If you can, sign in again first.`;
}
/** What the work of an agent costs, before a person gives its key. Null: no page of the company says it. */
export function whoPays({ company, pays }: Pick<AgentSignIn, "company" | "pays">): string | null {
  switch (pays) {
    case null: return null;
    case "use": return `You pay ${company} for what you use. This does not use your ${company} plan.`;
    case "plan": return `This uses your ${company} plan.`;
    case "plan_first": return `This uses your ${company} plan first. After that, you pay for what you use.`;
  }
}
/** A key that ended. `name` is the name of its agent. */
export const needsKeyLine = (name: string, signIn: AgentSignIn): string => `${isShared(signIn) ? signIn.company : name} needs a new key.`;
/** Who is signed in. A key names nobody, but it can serve several agents or have an end. */
export function signInLabel(signIn: AgentSignIn, drivers: Drivers): string | null {
  const { account_label, ends_at } = signIn;
  if (isShared(signIn)) return new Intl.ListFormat("en-GB").format(signIn.agents.map(agent => backendLabel(agent, drivers)));
  return account_label ?? (ends_at === null ? null : `Until ${new Date(ends_at * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`);
}
/** What the sign-in or the key of an agent does, in the list of connections. */
export function agentWorksLine(signIn: Pick<AgentSignIn, "company" | "pays" | "kind">): string {
  const works = "Works on cloud computers.";
  if (signIn.kind === "address" || signIn.pays === null) return works;
  return `${works} ${signIn.pays === "use" ? "You pay for what you use." : whoPays(signIn)}`;
}
/** Why an account of the cloud stays. */
export const tasksRunThere = (count: number): string =>
  count === 1 ? "1 task runs there. Move or finish it first." : `${count} tasks run there. Move or finish them first.`;
