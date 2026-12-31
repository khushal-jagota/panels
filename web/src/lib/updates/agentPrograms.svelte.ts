import { settingsHref } from "../settings/address";
import { chooseInSidebar, phonePlace } from "../pageMove/travel.svelte";
import { visit } from "../pageMove/visit";
import type { SidebarCard } from "../sidebarCards";
import type { UpdateStatus } from "./contracts";

const SEEN = "updates.programs.seen";
const seen = $state<{ failures: string[] }>({ failures: [] });
function closedBefore(): string {
  try { return localStorage.getItem(SEEN) ?? ""; } catch { return ""; }
}

/** One card for the updates that failed. A new failure opens a closed card again. */
export function agentProgramCard(status?: UpdateStatus): SidebarCard | null {
  const failures = (status?.agent_programs ?? []).flatMap(machine => machine.programs.flatMap(program =>
    program.state === "failed" && program.retry_id
      ? [{ id: program.retry_id, machine: machine.machine_id, place: `${program.name} on ${machine.name}` }] : []));
  const closed = closedBefore();
  if (failures.every(({ id }) => seen.failures.includes(id) || closed.includes(id))) return null;
  const [first, second] = failures;
  return {
    id: "agent-programs", kind: "problem", size: "medium", picture: "update",
    title: second ? `${failures.length} agents did not update` : "An agent did not update",
    line: !second ? first.place : failures.length === 2 ? `${first.place}, ${second.place}` : `${first.place}, and ${failures.length - 1} more`,
    action: "See why",
    close: () => {
      seen.failures = failures.map(({ id }) => id);
      try { localStorage.setItem(SEEN, seen.failures.join(" ")); } catch { /* Memory only. */ }
    },
    press: () => {
      const href = settingsHref("backends", first.machine);
      if (phonePlace.on) chooseInSidebar(href);
      else visit(href);
    },
  };
}
