import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

export type GitHubPrograms = {
  git_installed: boolean;
  gh_installed: boolean;
  /** A Mac without Git, which Apple's tools can install. */
  apple_tools?: true;
  git_command?: string;
};
export type GitHubRepository = {
  /** `owner/name` */
  full_name: string;
  default_branch: string;
  /** The connected account that opens it, and its name at GitHub. */
  account_id: string;
  account: string | null;
  project_id: string | null;
};
/** A machine gets 60 s for its answer, and the list of a large account needs longer. */
const MACHINE_LIMIT_MS = 70_000;
const LIST_LIMIT_MS = 120_000;

const on = (path: string, machineId: string) => `/api/github${path}?machine_id=${encodeURIComponent(machineId)}`;

/** Outside the change stream: each read asks the machine, which is itself a change on the server. */
export const programsQuery = (machineId: string) => queryOptions({
  queryKey: ["github-programs", machineId], retry: false, meta: { followsChangeStream: false },
  queryFn: () => fetchJson<GitHubPrograms>(on("/programs", machineId), { limitMs: MACHINE_LIMIT_MS }),
});
export async function readRepositories(): Promise<GitHubRepository[]> {
  const answer = await fetchJson<{ repositories: GitHubRepository[] }>("/api/github/repositories", { limitMs: LIST_LIMIT_MS });
  return answer.repositories;
}
/** One project for each, or one project of this name with all of them. */
export async function addProjects(chosen: readonly GitHubRepository[], together?: string): Promise<{ id: string }[]> {
  const { projects } = await mutateJson<{ projects: { id: string }[] }>("/api/github/projects", {
    method: "POST",
    body: { repositories: chosen.map(({ full_name, default_branch, account_id }) => ({ full_name, default_branch, account_id })), together }
  });
  return projects;
}
/** Opens Apple's window on that Mac. The person agrees there. */
export async function installGit(machineId: string): Promise<void> {
  await mutateJson(on("/git/install", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}

export function findRepositories(repositories: readonly GitHubRepository[], search: string): GitHubRepository[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return repositories.filter(({ full_name }) => words.every(word => full_name.toLowerCase().includes(word)));
}
export function githubOwnerAndName(address: string | null): string | null {
  return /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(address ?? "")?.[1] ?? null;
}
