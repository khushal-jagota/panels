import { reviewerLabel, type PrincipalValue } from "../../../server/shared/identity.ts";
import { agentReviewer, agentReviewerChoice, agentReviewerName } from "../../../server/shared/agentReviewer.ts";
import type { EmployeeConfigurationSnapshot, Principal } from "./types";

export type HolderOption = { value: string; label: string; detail?: string };

export const OWNER_HOLDER: Principal = { kind: "owner", id: "owner" };
export const CHIEF_HOLDER: Principal = { kind: "chief", id: "chief" };

/** The value of an agent is its ID, and the ID of a Manager has no slash. */
export const isAgentValue = (value: string): boolean => value.includes("/");

/** The model that the Ticket or the Worker type itself starts with, as a first choice of Reviewer. */
export function ownAgentValue(run: EmployeeConfigurationSnapshot): string {
  return agentReviewer({
    backend_key: run.employee_backend, account_id: run.employee_account_id ?? undefined, model: run.employee_launch_model ?? "", reasoning_effort: run.employee_launch_reasoning_effort
  }).id;
}
export { agentReviewer, agentReviewerChoice, agentReviewerName };

export function holderValue(holder: Principal | null): string {
  if (!holder) return "owner";
  return holder.kind === "owner" || holder.kind === "chief" ? holder.kind : holder.id;
}

export function holderOptionsFor(
  manager: { id: string; title: string } | null,
  holder: Principal | null = null,
  /** The value of the agent to offer. */
  agent?: string
): HolderOption[] {
  const options: HolderOption[] = [
    { value: "owner", label: "You" }
  ];
  if (manager) options.push({ value: manager.id, label: "Manager", detail: manager.title });
  if (!manager) options.push({ value: "chief", label: reviewerLabel(CHIEF_HOLDER) });
  if (agent) options.push({ value: agent, label: agentReviewerName(agent) });
  const current = holderValue(holder);
  if (!options.some((option) => option.value === current)) {
    if (holder?.kind === "manager") options.push({ value: current, label: "Manager", detail: holder.id });
    if (holder?.kind === "agent") options.push({ value: current, label: reviewerLabel(holder) });
    if (holder?.kind === "chief") options.push({ value: "chief", label: reviewerLabel(CHIEF_HOLDER) });
  }
  return options;
}

export function holderLabelFor(
  manager: { id: string; title: string } | null,
  holder: Principal | null
): string {
  const option = holderOptionsFor(manager, holder).find((candidate) => candidate.value === holderValue(holder));
  if (!option) return holder?.id || "You";
  return option.detail && option.value !== manager?.id ? `${option.label}, ${option.detail}` : option.label;
}

export function holderFromValue(
  value: string
): Principal {
  if (value === "owner") return OWNER_HOLDER;
  if (value === "chief") return CHIEF_HOLDER;
  return { kind: isAgentValue(value) ? "agent" : "manager", id: value };
}

export { reviewerLabel };

/** The words for a review that is coming, and for one that is finished. */
export function reviewWaiting(holder: PrincipalValue | null | undefined): string {
  if (!holder) return "No review";
  if (holder.kind === "agent") return `${reviewerLabel(holder)} review`;
  return holder.kind === "owner" ? "Your review" : holder.kind === "chief" ? "The Boss’s review" : "Manager review";
}
export function reviewDone(holder: Principal | null | undefined): string {
  if (!holder) return "Not reviewed";
  if (holder.kind === "agent") return `${reviewerLabel(holder)} reviewed`;
  return holder.kind === "owner" ? "You reviewed" : holder.kind === "chief" ? "The Boss reviewed" : "Manager reviewed";
}
