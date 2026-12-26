import { SEARCH_SERVICES, SETUP_STEPS, type MemoryAgentOption, type MemoryChoices, type MemoryProblem, type MemoryTokens, type MemoryPage, type ModelChoice, type SearchKey, type SearchService, type SetupStep, type WaitingClaim } from "../../../../server/memory/contracts";
import { PlannerFetchError } from "../api";
import { mutateJson } from "../mutate";
import { saveFailureText } from "../settings/saveFailure";
import { settingsHref } from "../settings/address";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

export type MemoryView = MemoryPage;
export { SETUP_STEPS };
export type { MemoryChoices, ModelChoice, SearchKey, SetupStep, WaitingClaim };
export type ClaimsView = { claims: readonly WaitingClaim[] };
export type SearchServiceId = SearchService;
/** Where a person gets a key. */
const KEY_PAGES: Record<SearchServiceId, string> = {
  voyage: "https://dashboard.voyageai.com/",
  openai: "https://platform.openai.com/api-keys",
  google: "https://aistudio.google.com/api-keys",
  openrouter: "https://openrouter.ai/settings/keys",
};
export const searchService = (id: SearchServiceId) => ({ id, name: SEARCH_SERVICES[id], url: KEY_PAGES[id] });
export const searchServices = (Object.keys(SEARCH_SERVICES) as SearchServiceId[]).map(searchService);

export type ModelUse = "notes" | "memory";
export type MemoryTokensView = { tokens: MemoryTokens | null };

export const MEMORY_NAME = "Self-improving staff";
export const SETUP_HREF = settingsHref("self-improving", "setup");

const newest = (agent: MemoryAgentOption, use: ModelUse) => use === "notes" ? agent.newest_small_model : agent.newest_middle_model;
const agentOf = (agents: readonly MemoryAgentOption[], key: string | undefined) => agents.find(({ backend_key }) => backend_key === key);

/** The saved model, or else the first agent that is signed in and has this model filled in. */
export function chosenModel(view: MemoryView, use: ModelUse): ModelChoice | null {
  const { agents } = view;
  const saved = view.choices?.[`${use}_model`];
  if (saved) return saved;
  const agent = agents.find(one => !one.signed_out && newest(one, use)) ?? agents.find(one => !one.signed_out) ?? agents[0];
  return agent ? { backend_key: agent.backend_key, model_id: null } : null;
}
/** Null when the agent has no such model, so the person must choose one. */
export function modelIdOf(agents: readonly MemoryAgentOption[], chosen: ModelChoice | null, use: ModelUse): string | null {
  const agent = agentOf(agents, chosen?.backend_key);
  if (!chosen || !agent) return null;
  return chosen.model_id ?? newest(agent, use);
}
export function pickModel(agents: readonly MemoryAgentOption[], use: ModelUse, backend_key: string, model_id: string): ModelChoice {
  const agent = agentOf(agents, backend_key)!;
  return { backend_key: agent.backend_key, model_id: newest(agent, use) === model_id ? null : model_id };
}
/** Each agent of the two models that must sign in first. */
export function signedOutAgents(view: MemoryView): readonly MemoryAgentOption[] {
  const keys = [chosenModel(view, "notes")?.backend_key, chosenModel(view, "memory")?.backend_key];
  return view.agents.filter(agent => agent.signed_out && keys.includes(agent.backend_key));
}

export type SetupState = "new" | "unfinished" | "starting" | "failed" | "done";
export function setupState({ choices, activity, problem }: MemoryView): SetupState {
  if (choices === null) return "new";
  if (choices.setup_step === null) return "done";
  if (choices.enabled || activity === "starting") return "starting";
  return problem ? "failed" : "unfinished";
}
/** Rounded so that the two never look the same. */
export const freeRam = ({ free_bytes, needed_bytes }: Extract<MemoryProblem, { kind: "too_little_ram" }>): string =>
  `It has ${(Math.floor(free_bytes / 1e8) / 10).toFixed(1)} GB of free memory (RAM), and this needs ${(Math.ceil(needed_bytes / 1e8) / 10).toFixed(1)} GB.`;
export function setupFailure(problem: MemoryProblem | null): string {
  if (problem?.kind === "did_not_answer") return `${problem.agent_label} did not answer on the home machine. Nothing was read.`;
  if (problem?.kind === "signed_out") return `${problem.agent_label} is not signed in on the home machine. Nothing was read.`;
  if (problem?.kind === "no_model") return "An agent does not have the chosen model now. Nothing was read.";
  if (problem?.kind === "disk_is_full") return "The home machine does not have enough free disk space. The memory needs 1 GB. Nothing was read.";
  if (problem?.kind === "too_little_ram") return `The home machine is too full now. ${freeRam(problem)} Nothing was started.`;
  return "The memory could not start. Nothing was read.";
}

/** Sends only the change, so that an old page brings no old choice back. A key is checked at its service first, and null removes it. */
export function saveMemory(view: MemoryView | undefined, change: Partial<MemoryChoices>, search_key?: SearchKey | null): Promise<MemoryView> {
  const zone = change.enabled || !view?.choices ? { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {};
  return mutateJson<MemoryView>("/api/memory", { method: "PUT", body: { ...change, ...zone, ...(search_key === undefined ? {} : { search_key }) } });
}
/** The server names the service in its own words, so nothing stands before them. */
export function searchKeyFailure(error: unknown): string {
  return error instanceof PlannerFetchError && (error.code === "search_key_refused" || error.code === "search_service_away")
    ? error.message : saveFailureText(error, "Could not save the key.");
}
export const tryMemoryAgain = () => mutateJson<MemoryView>("/api/memory/try-again", { method: "POST" });
/** Only the notes that could not be read. No night starts. */
export const readNotesAgain = () => mutateJson<MemoryView>("/api/memory/learning/try-again", { method: "POST" });
/** The User read the list of the first removal and said yes. */
export const allowRemoval = () => mutateJson<MemoryView>("/api/memory/allow-removal", { method: "POST" });

/** The answer holds the claims that still wait. */
export const judgeClaims = (claims: readonly number[], accepted: boolean) => mutateJson<ClaimsView>("/api/memory/claims/judge", { method: "POST", body: { claims, accepted } });
/** A claim that is newer than this one brings the card back. */
export const skipClaims = (newest: number) => mutateJson("/api/review-skips/claims", { method: "POST", body: { newest } });
/** Who believes it, and how sure they are. */
export function claimHolder({ holder, weight }: WaitingClaim): string {
  const name = holder === "brain" ? "Your staff" : holder === "world" ? "Common knowledge"
    : holder.slice(holder.lastIndexOf("/") + 1).split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return `${name}, ${weight >= 0.8 ? "very sure" : weight >= 0.65 ? "fairly sure" : weight >= 0.5 ? "not very sure" : "a guess"}`;
}

/** The card stays until the memory is on or the person closes it. */
export function offerMemory(view: MemoryView | undefined, setupIsOpen: boolean): void {
  const id = "self-improving-staff";
  const state = view?.available && view.agents.length && !setupIsOpen ? setupState(view) : null;
  const card: SidebarCard | null = state === "new" || state === "unfinished" ? {
    id, kind: "step", size: "medium", picture: "self-improving", title: "Give your staff a memory",
    line: state === "new" ? "Say things once." : "Not on yet.", action: state === "new" ? "Set up" : "Continue",
    press: () => { window.location.hash = SETUP_HREF; },
  } : null;
  sidebarRequests.update(({ [id]: _, ...others }) => card ? { ...others, [id]: card } : others);
}
