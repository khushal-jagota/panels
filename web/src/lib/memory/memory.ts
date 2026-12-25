import type { MemoryActivity, MemoryAgentOption, MemoryChoices, MemoryProblem, MemoryTokens } from "../../../../server/memory/contracts";
import { mutateJson } from "../mutate";
import { settingsHref } from "../settings/address";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

export type MemoryView = {
  available: boolean;
  choices: MemoryChoices | null;
  search_key_saved: boolean;
  activity: MemoryActivity;
  problem: MemoryProblem | null;
  agents: readonly MemoryAgentOption[];
};
export type MemoryTokensView = { tokens: MemoryTokens | null };
export type MemorySize = "small" | "middle";
/** The two models are of one agent. Null follows the newest model of its family. */
export type ChosenModels = { backend_key: string; small_model: string | null; middle_model: string | null };

export const MEMORY_NAME = "Self-improving staff";

const newest = (agent: MemoryAgentOption, size: MemorySize) => size === "small" ? agent.newest_small_model : agent.newest_middle_model;
export function modelOf(agents: readonly MemoryAgentOption[], chosen: ChosenModels, size: MemorySize): string | null {
  const agent = agents.find(({ backend_key }) => backend_key === chosen.backend_key);
  return chosen[`${size}_model`] ?? (agent ? newest(agent, size) : null);
}
/** The first agent that is signed in and has both models filled in, or else the first agent. */
export function firstModels(agents: readonly MemoryAgentOption[]): ChosenModels | null {
  const agent = agents.find(one => !one.signed_out && one.newest_small_model && one.newest_middle_model) ?? agents.find(one => !one.signed_out) ?? agents[0];
  return agent ? { backend_key: agent.backend_key, small_model: null, middle_model: null } : null;
}
/** A model of another agent changes both, because one agent answers for the memory. */
export function withModel(agents: readonly MemoryAgentOption[], chosen: ChosenModels, size: MemorySize, backend_key: string, model_id: string): ChosenModels {
  const agent = agents.find(one => one.backend_key === backend_key);
  const kept = chosen.backend_key === backend_key ? chosen : { backend_key, small_model: null, middle_model: null };
  return { ...kept, [`${size}_model`]: agent && newest(agent, size) === model_id ? null : model_id };
}

export const saveMemory = (choices: MemoryChoices, search_key?: string | null) =>
  mutateJson<MemoryView>("/api/memory", { method: "PUT", body: { ...choices, ...(search_key === undefined ? {} : { search_key }) } });
export const tryMemoryAgain = () => mutateJson<MemoryView>("/api/memory/try-again", { method: "POST" });

/** The card stays until the person sets it up or closes it. */
export function offerMemory(view: MemoryView | undefined): void {
  const id = "self-improving-staff";
  const card: SidebarCard | null = view?.available && view.choices === null && view.agents.length ? {
    id, kind: "step", size: "medium", picture: "self-improving", title: MEMORY_NAME, line: "They learn your taste.", action: "Set up",
    press: () => { window.location.hash = settingsHref("self-improving"); },
  } : null;
  sidebarRequests.update(({ [id]: _, ...others }) => card ? { ...others, [id]: card } : others);
}
