import type { CloudProblem, CloudView } from "../../../../server/shared/cloud";
import type { KeptWorkView } from "../../../../server/machines/contracts";
import type { DriverPresentation } from "../drivers/contracts";
import { backendLabel, driverFor } from "../drivers/presentation";

/** The company that runs the computers. Its key is the `account` of a problem with its sign-in. */
export const CLOUD_SELLER = {
  key: "fly", name: "Fly.io",
  /** Its one page for the card, the spending and the plan. */
  billing_page: "https://fly.io/dashboard/personal/billing",
} as const;
/** What a person signs in to: the company of the computers, or the account that the agent itself names. */
export function cloudAccountName(key: string, drivers: readonly DriverPresentation[] | undefined): string {
  return key === CLOUD_SELLER.key ? CLOUD_SELLER.name : driverFor(key, drivers)?.account_name ?? backendLabel(key, drivers);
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

/** Who has the computer, as a person calls it in a sentence. */
export type CloudOwnerKind = "ticket" | "manager";
export type CloudStep = "sign_in" | "try_again" | "start_new" | "open_billing" | "see_computers" | "change_plan" | "delete_with_work" | "ask_to_push";
export type CloudProblemWords = {
  /** Neutral: nothing is broken, and no person must act. */
  tone: "red" | "neutral";
  line: string;
  body: string;
  work: { kept: readonly KeptWorkView[]; count: number } | null;
  steps: readonly { step: CloudStep; label: string; variant: "primary" | "secondary" | "ghost" }[];
};
export function cloudProblemWords(problem: CloudProblem, owner: CloudOwnerKind, drivers: readonly DriverPresentation[] | undefined): CloudProblemWords {
  const noun = owner === "ticket" ? "task" : "Manager";
  const seller = CLOUD_SELLER.name;
  switch (problem.kind) {
    case "sign_in": return { tone: "red", line: `${cloudAccountName(problem.account, drivers)} needs a new sign-in.`, body: `The ${noun} goes on by itself after that. Nothing is lost.`, work: null,
      steps: [{ step: "sign_in", label: "Sign in again", variant: "primary" }] };
    case "payment": return { tone: "red", line: `${seller} stopped the computer. It needs a payment.`, body: `Nothing is lost. The ${noun} goes on after you pay.`, work: null,
      steps: [{ step: "try_again", label: "Try again", variant: "secondary" }, { step: "open_billing", label: `Open billing at ${seller} ↗`, variant: "primary" }] };
    case "plan_full": return { tone: "neutral", line: `All cloud computers of your ${seller} plan are in use.`, body: `This ${noun} starts by itself when one is free.`, work: null,
      steps: [{ step: "see_computers", label: "See the computers", variant: "secondary" }, { step: "change_plan", label: "Change the plan ↗", variant: "secondary" }] };
    case "lost": return { tone: "red", line: "The cloud computer is lost.", body: "Pushed work and the conversation are safe. Work that was not pushed is gone.", work: null,
      steps: [{ step: "start_new", label: "Start on a new computer", variant: "primary" }] };
    case "setup_failed": return { tone: "red", line: `This ${noun} couldn’t start.`, body: problem.reason, work: null,
      steps: [{ step: "try_again", label: "Restart and retry", variant: "secondary" }] };
    case "work_not_pushed": return { tone: "neutral", line: "The cloud computer stays. It holds work that is not pushed.", body: "This work is only there:", work: problem,
      steps: [{ step: "delete_with_work", label: "Delete it with the work…", variant: "ghost" }, { step: "ask_to_push", label: `Ask the ${owner === "ticket" ? "Worker" : "Manager"} to push it`, variant: "primary" }] };
  }
}
