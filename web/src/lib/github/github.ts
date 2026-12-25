import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

export type GitHubPrograms = {
  git_installed: boolean;
  gh_installed: boolean;
  /** A Mac without Git, which Apple's tools can install. */
  apple_tools?: true;
};
export type GitHubRepository = {
  /** `owner/name` */
  full_name: string;
  default_branch: string;
  /** The account that opens it. Its project keeps this account. */
  account_id: string;
  project_id: string | null;
};
/** A machine gets 60 s for its answer, and a large account needs longer for its list. */
const MACHINE_LIMIT_MS = 70_000;
const LIST_LIMIT_MS = 120_000;

const on = (path: string, machineId: string) => `/api/github${path}?machine_id=${encodeURIComponent(machineId)}`;

/** Outside the change stream: each read asks the machine, which is itself a change on the server. */
export const programsQuery = (machineId: string) => queryOptions({
  queryKey: ["github-programs", machineId], retry: false, meta: { followsChangeStream: false },
  queryFn: () => fetchJson<GitHubPrograms>(on("/programs", machineId), { limitMs: MACHINE_LIMIT_MS }),
});
export async function readRepositories(): Promise<GitHubRepository[]> {
  return (await fetchJson<{ repositories: GitHubRepository[] }>("/api/github/repositories", { limitMs: LIST_LIMIT_MS })).repositories;
}
export async function addProjects(chosen: readonly GitHubRepository[]): Promise<void> {
  await mutateJson("/api/github/projects", {
    method: "POST",
    body: { repositories: chosen.map(({ full_name, default_branch, account_id }) => ({ full_name, default_branch, account_id })) }
  });
}
/** Opens Apple's window on that Mac. The person agrees there. */
export async function installGit(machineId: string): Promise<void> {
  await mutateJson(on("/git/install", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}
export function findRepositories(repositories: readonly GitHubRepository[], search: string): GitHubRepository[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return repositories.filter(({ full_name }) => words.every(word => full_name.toLowerCase().includes(word)));
}
