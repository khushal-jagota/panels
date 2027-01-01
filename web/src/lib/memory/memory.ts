import { visit } from "../pageMove/visit";
import { SEARCH_SERVICES, SETUP_STEPS, type MemoryAccountModels, type MemoryAgentOption, type MemoryChoices, type MemoryTokens, type MemoryPage, type ModelChoice, type SearchKey, type SearchService, type SetupStep, type WaitingClaim, type WorkingText, type WorkingTextChange } from "../../../../server/memory/contracts";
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

export type ModelUse = "notes" | "memory" | "deep" | "subagent";
export type MemoryTokensView = { tokens: MemoryTokens | null };

export const MEMORY_NAME = "Self-improving staff";
export const SETUP_HREF = settingsHref("self-improving", "setup");

const newest = (agent: MemoryAccountModels, use: ModelUse) => use === "notes" ? agent.newest_small_model : use === "deep" ? agent.newest_deep_model ?? null : agent.newest_middle_model;
/** The models of the chosen account, or else of the default one. */
export const modelsOf = (agents: readonly MemoryAgentOption[], chosen: Pick<ModelChoice, "backend_key" | "account_id"> | null): MemoryAccountModels | undefined => {
  const agent = agentOf(agents, chosen?.backend_key);
  return agent?.accounts?.find(({ account_id }) => account_id === chosen?.account_id) ?? agent;
};
const agentOf = (agents: readonly MemoryAgentOption[], key: string | undefined) => agents.find(({ backend_key }) => backend_key === key);

/** The saved model, or else the first agent that is signed in and has this model filled in. */
export function chosenModel(view: MemoryView, use: ModelUse): ModelChoice | null {
  const { agents } = view;
  const saved = view.choices?.[`${use}_model`];
  if (saved) return saved;
  const middle = view.choices?.memory_model;
  if (middle && (use === "deep" || use === "subagent")) {
    const agent = modelsOf(agents, middle);
    if (use === "deep") return { ...middle, model_id: agent?.newest_middle_model ?? middle.model_id };
    return { ...middle, model_id: middle.model_id ?? agent?.newest_middle_model ?? null };
  }
  const agent = agents.find(one => !one.signed_out && newest(one, use)) ?? agents.find(one => !one.signed_out) ?? agents[0];
  return agent ? { backend_key: agent.backend_key, model_id: null } : null;
}
/** Null when the agent has no such model, so the person must choose one. */
export function modelIdOf(agents: readonly MemoryAgentOption[], chosen: ModelChoice | null, use: ModelUse): string | null {
  const agent = modelsOf(agents, chosen);
  if (!chosen || !agent) return null;
  return chosen.model_id ?? newest(agent, use);
}
/** Null is the start of Writing, so that a newer model of that family takes over by itself. */
export function pickModel(view: MemoryView, use: ModelUse, program: string, account_id: string | null, model_id: string): ModelChoice | null {
  const { backend_key } = agentOf(view.agents, program)!;
  const models = modelsOf(view.agents, { backend_key, account_id })!;
  const middle = view.choices?.memory_model;
  const usual = agentOf(view.agents, program)!.accounts?.find(({ is_default }) => is_default)?.account_id;
  if (use === "deep" && backend_key === middle?.backend_key && (account_id ?? usual) === (middle.account_id ?? usual) && model_id === models.newest_middle_model) return null;
  return { backend_key, account_id, model_id: newest(models, use) === model_id ? null : model_id };
}
/** Each selected account that must sign in first. */
export function signedOutAgents(view: MemoryView): readonly { backend_key: string; account_id?: string; label: string }[] {
  const found = (["notes", "memory", "deep", "subagent"] as const).flatMap(use => {
    const chosen = chosenModel(view, use), agent = agentOf(view.agents, chosen?.backend_key);
    if (!agent || !modelsOf(view.agents, chosen)?.signed_out) return [];
    const account = agent.accounts?.find(one => chosen?.account_id ? one.account_id === chosen.account_id : one.is_default);
    return [{ backend_key: agent.backend_key as string, account_id: account?.account_id, label: account && agent.accounts!.length > 1 ? `${agent.label} (${account.name})` : agent.label }];
  });
  return [...new Map(found.map(one => [`${one.backend_key}/${one.account_id}`, one])).values()];
}

export type SetupState = "new" | "unfinished" | "starting" | "failed" | "done";
export function setupState({ choices, activity, problem }: MemoryView): SetupState {
  if (choices === null) return "new";
  if (choices.setup_step === null) return "done";
  if (choices.enabled || activity === "starting") return "starting";
  return problem ? "failed" : "unfinished";
}

/** What the first start downloads, or how far it is. Null when nothing must come. */
export function downloadWords({ programs_download: download }: MemoryView): string | null {
  if (!download) return null;
  const { total_bytes, downloaded_bytes } = download;
  return downloaded_bytes === null ? `This downloads ${Math.round(total_bytes / 1e6)} MB.`
    : `Downloading, ${Math.floor(downloaded_bytes / total_bytes * 100)}%`;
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

/** The answer holds the claims that still wait. */
export const judgeClaims = (claims: readonly number[], accepted: boolean) => mutateJson<ClaimsView>("/api/memory/claims/judge", { method: "POST", body: { claims, accepted } });
/** A claim that is newer than this one brings the card back. */
export const skipClaims = (newest: number) => mutateJson("/api/review-skips/claims", { method: "POST", body: { newest } });
/** Who believes it, and how sure they are. */
export const WORKING_TEXT_NAME = "How your staff works with you";
export const changeWorkingText = (body: WorkingTextChange) => mutateJson<WorkingText>("/api/memory/working-text", { method: "PUT", body });
/** Other words bring the card back. */
export const skipWorkingText = (text: string) => mutateJson("/api/review-skips/working-text", { method: "POST", body: { text } });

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
    press: () => { visit(SETUP_HREF); },
  } : null;
  sidebarRequests.update(({ [id]: _, ...others }) => card ? { ...others, [id]: card } : others);
}
