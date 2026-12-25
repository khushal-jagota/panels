import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { installAgent } from "../conversation/agentInstall";
import { request, type BackendSignIn } from "../conversation/wire";
import { QUEUED_BACKEND_UPDATE_LIMIT_MS } from "../requestLimit/config";
import type { SheetPorts } from "../conversation/backendSignInSheet";

export type GitHubStatus = {
  git_installed: boolean;
  /** GitHub's own tool, which keeps the sign-in. */
  gh_installed: boolean;
  apple_tools?: true;
  git_command?: string;
  /** "unknown": GitHub did not answer. */
  state: "connected" | "not_connected" | "unknown";
  account: string | null;
  installing_gh?: boolean;
  gh_install_failure?: string;
};
export type GitHubRepository = {
  /** `owner/name` */
  full_name: string;
  default_branch: string;
  project_id: string | null;
};

/** The sheet calls this agent and backend "github", which no driver uses. */
export const GITHUB_KEY = "github";
/** A machine gets 60 s for its answer, and 110 s for the list of a large account. */
const MACHINE_LIMIT_MS = 70_000;
const LIST_LIMIT_MS = 120_000;
const INSTALL_POLL_MS = 5_000;

const on = (path: string, machineId: string) => `/api/github${path}?machine_id=${encodeURIComponent(machineId)}`;

export function readGitHub(machineId: string): Promise<GitHubStatus> {
  return fetchJson(on("", machineId), { limitMs: MACHINE_LIMIT_MS });
}
/** Outside the change stream: each read asks the machine, which is itself a change on the server. */
export const githubQuery = (machineId: string) => queryOptions({
  queryKey: ["github", machineId], queryFn: () => readGitHub(machineId), retry: false,
  refetchInterval: (query: { state: { data?: GitHubStatus } }) => query.state.data?.installing_gh ? INSTALL_POLL_MS : false,
  meta: { followsChangeStream: false }
});
export async function readRepositories(machineId: string): Promise<GitHubRepository[]> {
  const answer = await fetchJson<{ repositories: GitHubRepository[] }>(on("/repositories", machineId), { limitMs: LIST_LIMIT_MS });
  return answer.repositories;
}
/** One project for each, or one project of this name with all of them. */
export async function addProjects(chosen: readonly GitHubRepository[], together?: string): Promise<{ id: string }[]> {
  const { projects } = await mutateJson<{ projects: { id: string }[] }>("/api/github/projects", {
    method: "POST",
    body: { repositories: chosen.map(({ full_name, default_branch }) => ({ full_name, default_branch })), together }
  });
  return projects;
}
/** The machine to ask for repositories: the home if it is connected, otherwise another one. */
export async function connectedMachine(machines: readonly { machine_id: string; available: boolean; is_home: boolean }[]):
  Promise<{ machineId: string; account: string } | null> {
  const found = await Promise.all(machines.filter(machine => machine.available).map(async machine => {
    const status = await readGitHub(machine.machine_id).catch(() => null);
    return status?.state === "connected" ? { machineId: machine.machine_id, account: status.account ?? "", home: machine.is_home } : null;
  }));
  return found.find(machine => machine?.home) ?? found.find(machine => machine !== null) ?? null;
}
/** Opens Apple's window on that Mac. The person agrees there. */
export async function installGit(machineId: string): Promise<void> {
  await mutateJson(on("/git/install", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}
export async function useForGit(machineId: string): Promise<void> {
  await mutateJson(on("/git", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}

export function githubSheetPorts(reload: (machineId: string) => Promise<void>): SheetPorts {
  const signIn = <T,>(machineId: string, method: string, path = "") =>
    request<{ sign_in: T }>(on(`/sign-in${path}`, machineId), { method }, MACHINE_LIMIT_MS);
  return {
    machine: machineId => ({
      start: () => signIn<BackendSignIn>(machineId, "POST"),
      read: () => signIn<BackendSignIn | null>(machineId, "GET"),
      cancel: (_key, sessionId) => signIn<BackendSignIn>(machineId, "DELETE", `/${encodeURIComponent(sessionId)}`),
      submitReturnUrl: () => Promise.reject(new Error("GitHub gives nothing to paste."))
    }),
    install: (_key, machineId, left) => {
      const body = JSON.stringify({ install_id: crypto.randomUUID() });
      return installAgent(() => request(on("/install", machineId),
        { method: "POST", headers: { "Content-Type": "application/json" }, body }, QUEUED_BACKEND_UPDATE_LIMIT_MS), left);
    },
    signOut: (_key, machineId) => signIn<null>(machineId, "DELETE"),
    reloadCards: reload,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
  };
}

export function findRepositories(repositories: readonly GitHubRepository[], search: string): GitHubRepository[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return repositories.filter(({ full_name }) => words.every(word => full_name.toLowerCase().includes(word)));
}

export async function signOutOfGitHub(machineId: string): Promise<void> {
  await request(on("/sign-in", machineId), { method: "DELETE" }, MACHINE_LIMIT_MS);
}

/** `owner/name` of a project's code on GitHub, or null for code that is elsewhere. */
export function githubOwnerAndName(address: string | null): string | null {
  return /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(address ?? "")?.[1] ?? null;
}

export type MachineConnection = { text: string; action: "connect" | "sign_out" | "check_again" | null };
export function machineConnection(facts: {
  available: boolean;
  status: GitHubStatus | null;
  reading: boolean;
  error: string | null;
  /** Another machine is connected, so this one is the gap. */
  othersConnected: boolean;
}): MachineConnection {
  if (!facts.available) return { text: "Away", action: null };
  // A row that is connected stays so while it is read again, unless that read fails.
  if (facts.status?.installing_gh && facts.error === null) return { text: "Installing GitHub's tool…", action: null };
  if (facts.reading && (facts.status?.state !== "connected" || facts.error !== null)) return { text: "Checking…", action: null };
  if (facts.error !== null) return { text: facts.error, action: "check_again" };
  if (facts.status === null) return { text: "Checking…", action: null };
  if (!facts.status.git_installed) return { text: "Git is missing. Install it there, then check again.", action: "check_again" };
  if (facts.status.gh_install_failure) return { text: `The last install failed. ${facts.status.gh_install_failure}`, action: "connect" };
  if (facts.status.state === "connected") return { text: `Connected as ${facts.status.account}`, action: "sign_out" };
  if (facts.status.state === "unknown") return { text: "GitHub did not answer.", action: "check_again" };
  return { text: facts.othersConnected ? "Not connected. Work there cannot open private code." : "Not connected", action: "connect" };
}
