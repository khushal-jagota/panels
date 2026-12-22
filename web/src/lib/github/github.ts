/** GitHub on a machine, as the server reads it there. The setup and Settings use these. */
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import type { BackendSignIn } from "../conversation/wire";
import type { SheetPorts } from "../conversation/backendSignInSheet";

export type GitHubStatus = {
  git_installed: boolean;
  /** GitHub's own tool, which keeps the sign-in. */
  gh_installed: boolean;
  /** "unknown": GitHub did not answer. */
  state: "connected" | "not_connected" | "unknown";
  account: string | null;
};
export type GitHubRepository = {
  /** `owner/name` */
  full_name: string;
  default_branch: string;
  is_private: boolean;
  /** The project that has this code already. */
  project_id: string | null;
};

/** The sheet calls this agent and backend "github", which no driver uses. */
export const GITHUB_KEY = "github";
/** A machine gets 60 s for its answer, and 110 s for the list of a large account. */
const MACHINE_LIMIT_MS = 70_000;
const LIST_LIMIT_MS = 120_000;

const on = (path: string, machineId: string) => `/api/github${path}?machine_id=${encodeURIComponent(machineId)}`;

export function readGitHub(machineId: string): Promise<GitHubStatus> {
  return fetchJson(on("", machineId), { limitMs: MACHINE_LIMIT_MS });
}
export async function readRepositories(machineId: string): Promise<GitHubRepository[]> {
  const answer = await fetchJson<{ repositories: GitHubRepository[] }>(on("/repositories", machineId), { limitMs: LIST_LIMIT_MS });
  return answer.repositories;
}
/** Each chosen repository becomes a project, unless one has it already. */
export async function addProjects(chosen: readonly GitHubRepository[]): Promise<void> {
  await mutateJson("/api/github/projects", {
    method: "POST",
    body: { repositories: chosen.map(({ full_name, default_branch }) => ({ full_name, default_branch })) }
  });
}
/** Git on the machine takes the connected account, in place of the one it used. */
export async function useForGit(machineId: string): Promise<void> {
  await mutateJson(on("/git", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}

/** What the shared sign-in sheet needs to connect GitHub on each machine in turn. */
export function githubSheetPorts(reload: (machineId: string) => Promise<void>): SheetPorts {
  const signIn = <T,>(machineId: string, method: string, path = "") =>
    fetchJson<{ sign_in: T }>(on(`/sign-in${path}`, machineId), { method, limitMs: MACHINE_LIMIT_MS });
  return {
    machine: machineId => ({
      start: () => signIn<BackendSignIn>(machineId, "POST"),
      read: () => signIn<BackendSignIn | null>(machineId, "GET"),
      cancel: (_key, sessionId) => signIn<BackendSignIn>(machineId, "DELETE", `/${encodeURIComponent(sessionId)}`),
      submitReturnUrl: () => Promise.reject(new Error("GitHub gives nothing to paste."))
    }),
    signOut: (_key, machineId) => signIn<null>(machineId, "DELETE"),
    reloadCards: reload,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
  };
}

/** The repositories whose name or owner holds every word of the search. */
export function findRepositories(repositories: readonly GitHubRepository[], search: string): GitHubRepository[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return repositories.filter(({ full_name }) => words.every(word => full_name.toLowerCase().includes(word)));
}
