import { reviewerLabel } from "../../../server/shared/identity.ts";
import type { Principal } from "./types";

export type HolderOption = { value: string; label: string; detail?: string };

export const OWNER_HOLDER: Principal = { kind: "owner", id: "owner" };
export const CHIEF_HOLDER: Principal = { kind: "chief", id: "chief" };

export function holderValue(holder: Principal | null): string {
  if (!holder) return "owner";
  return holder.kind === "owner" || holder.kind === "chief" ? holder.kind : holder.id;
}

export function holderOptionsFor(
  manager: { id: string; title: string } | null,
  holder: Principal | null = null
): HolderOption[] {
  const options: HolderOption[] = [
    { value: "owner", label: "You" }
  ];
  if (manager) options.push({ value: manager.id, label: "Manager", detail: manager.title });
  if (!manager) options.push({ value: "chief", label: reviewerLabel(CHIEF_HOLDER) });
  const current = holderValue(holder);
  if (!options.some((option) => option.value === current)) {
    if (holder?.kind === "manager") options.push({ value: current, label: "Manager", detail: holder.id });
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
  return option.detail && option.value !== manager?.id ? `${option.label} · ${option.detail}` : option.label;
}

export function holderFromValue(
  value: string
): Principal {
  if (value === "owner") return OWNER_HOLDER;
  if (value === "chief") return CHIEF_HOLDER;
  return { kind: "manager", id: value };
}

export { reviewerLabel };

/** The words for a review that is coming, and for one that is finished. */
export function reviewWaiting(holder: { kind: string } | null | undefined): string {
  if (!holder) return "No review";
  return holder.kind === "owner" ? "Your review" : holder.kind === "chief" ? "The Boss’s review" : "Manager review";
}
export function reviewDone(holder: Principal | null | undefined): string {
  if (!holder) return "Not reviewed";
  return holder.kind === "owner" ? "You reviewed" : holder.kind === "chief" ? "The Boss reviewed" : "Manager reviewed";
}
