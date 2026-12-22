import { agent_is_ready, agent_needs_sign_in } from "../../../../server/home_setup/ready_agent";
import { backendCanBeInstalled, backendCanBeSignedIn } from "../conversation/backendSignIn";
import { incompleteModelsReason } from "../conversation/modelPicker";
import type { BackendSnapshot } from "../conversation/wire";
import type { DriverPresentation } from "../drivers/contracts";

/** What a person can do with one agent of the machine, and what keeps it from work. */
export type AgentRow = {
  state: "ready" | "installing" | "sign_in" | "install_failed" | "installed_by_person" | "cannot_answer";
  problem: string | null;
  /** What a ready agent lacks. It does not stop Continue. */
  warning?: string;
};

export function agentRow(card: BackendSnapshot, driver: DriverPresentation): AgentRow {
  if (agent_is_ready(card)) {
    const warning = incompleteModelsReason(card, card.machine_agent_name ?? driver.label);
    return { state: "ready", problem: null, ...(warning ? { warning } : {}) };
  }
  if (card.pending_update?.outcome === "queued") return { state: "installing", problem: null };
  if (!card.installed) {
    if (backendCanBeInstalled(card))
      return card.install_failure ? { state: "install_failed", problem: card.install_failure } : { state: "sign_in", problem: null };
    if (driver.installed_by_person) return { state: "installed_by_person", problem: null };
    return { state: "cannot_answer", problem: card.install_note ?? card.diagnoses[0] ?? null };
  }
  if (agent_needs_sign_in(card) && backendCanBeSignedIn(card)) return { state: "sign_in", problem: null };
  // Some agents do not say whether they are signed in. Without a sign-in they list no models.
  if (backendCanBeSignedIn(card) && card.available_models.length === 0 && card.identity?.status !== "authenticated")
    return { state: "sign_in", problem: card.diagnoses[0] ?? null };
  return { state: "cannot_answer", problem: card.diagnoses[0] ?? card.identity?.detail ?? null };
}
