import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { fetchJson, PlannerFetchError } from "../api";
import { mutateJsonAndWaitForScreen } from "../mutate";
import { replaceAddress } from "../phone/phoneHistory";
import { parseWorkspaceAddress, workspaceAddress } from "../workspaceAddress";

/** Managers that left the screen at the press, until the sidebar's own data shows them archived. */
export const leavingManagers = new SvelteSet<string>();
export const archiveFailures = new SvelteMap<string, Error>();
const confirmed = new SvelteSet<string>();

const LOOKS_AFTER_LOST_ANSWER = 6;
const LOOK_PAUSE_MS = 3000;

export async function archiveManager(id: string): Promise<void> {
  if (leavingManagers.has(id)) return;
  archiveFailures.delete(id);
  leavingManagers.add(id);
  const leftPage = leavePage(id);
  try {
    await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/archive`,
      { method: "POST", body: { tickets_to: "chief" }, transport: "http" });
  } catch (error) {
    const refused = error instanceof PlannerFetchError && error.isPlannerError === true;
    if (!await isArchived(id, refused)) {
      leavingManagers.delete(id);
      archiveFailures.set(id, refused ? error as Error : new Error("Regular Staff lost the connection. The Manager is not archived."));
      // Only a person who is still where the press left them goes back.
      if (leftPage && location.hash === leftPage.to) replaceAddress(leftPage.from);
      return;
    }
  }
  confirmed.add(id);
}

/** The sidebar can get the news after the answer, so a Manager stays hidden until it does. */
export function forgetArchived(stillActive: ReadonlySet<string>): void {
  for (const id of confirmed) {
    if (stillActive.has(id)) continue;
    confirmed.delete(id);
    leavingManagers.delete(id);
  }
}

/** A restore makes the Manager active before the sidebar ever showed it archived. */
export function forgetArchive(id: string): void {
  confirmed.delete(id);
  leavingManagers.delete(id);
  archiveFailures.delete(id);
}

function leavePage(id: string): { from: string; to: string } | null {
  const from = location.hash;
  const selection = parseWorkspaceAddress(from)?.selection;
  if (selection?.kind !== "manager" || selection.id !== id) return null;
  const to = workspaceAddress({ kind: "chief" });
  replaceAddress(to);
  return { from, to };
}

/**
 * A lost answer proves nothing, and the server can still be stopping the Manager. So look until
 * it is archived, or until the server has answered often enough that it is not.
 */
async function isArchived(id: string, refused: boolean): Promise<boolean> {
  for (let looks = 1; ; ) {
    try {
      const manager = await fetchJson<{ archived_at: number | null }>(
        `/api/managers?detail=full&id=${encodeURIComponent(id)}`, { cache: "no-store", transport: "http" });
      if (manager.archived_at != null) return true;
      if (refused || looks++ >= LOOKS_AFTER_LOST_ANSWER) return false;
    } catch (error) {
      if (error instanceof PlannerFetchError && error.isPlannerError) return error.code === "not_found";
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_PAUSE_MS));
  }
}
