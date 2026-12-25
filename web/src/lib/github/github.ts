import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

export type GitHubPrograms = {
  git_installed: boolean;
  gh_installed: boolean;
  /** A Mac without Git, which Apple's tools can install. */
  apple_tools?: true;
};
/** A machine gets 60 s for its answer. */
const MACHINE_LIMIT_MS = 70_000;

const on = (path: string, machineId: string) => `/api/github${path}?machine_id=${encodeURIComponent(machineId)}`;

/** Outside the change stream: each read asks the machine, which is itself a change on the server. */
export const programsQuery = (machineId: string) => queryOptions({
  queryKey: ["github-programs", machineId], retry: false, meta: { followsChangeStream: false },
  queryFn: () => fetchJson<GitHubPrograms>(on("/programs", machineId), { limitMs: MACHINE_LIMIT_MS }),
});
/** Opens Apple's window on that Mac. The person agrees there. */
export async function installGit(machineId: string): Promise<void> {
  await mutateJson(on("/git/install", machineId), { method: "POST", body: {}, limitMs: MACHINE_LIMIT_MS });
}
