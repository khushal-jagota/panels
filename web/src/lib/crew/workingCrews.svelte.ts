import { createQueries } from "@tanstack/svelte-query";
import type { ViewWorkingTicket } from "../navigation/contracts";
import { queries } from "../queryCatalogue";
import { EXTERNAL_LOCALE, machineActivityKnown } from "../ticketMachines";

/** The IDs of the Tickets that work now, for each card. Null while the server's word is not current.
 *  A Ticket whose machine is away has an unknown state, so it does not count (MachineActivityMark). */
export function workingCrews(source: () => readonly ViewWorkingTicket[] | null): { of: (parentId: string) => string[] | null } {
  const machines = $derived([...new Set((source() ?? []).filter((ticket) => ticket.locale === EXTERNAL_LOCALE).map((ticket) => ticket.machine_id))]);
  const health = createQueries(() => ({ queries: machines.map((id) => ({ ...queries.executorHealth(id), refetchInterval: false as const })) }));
  const crews = $derived.by(() => {
    const tickets = source();
    if (!tickets) return null;
    const known = new Set(machines.filter((_, index) => !health[index]?.isError && machineActivityKnown(health[index]?.data)));
    const byParent = new Map<string, string[]>();
    for (const ticket of tickets) {
      if (ticket.locale === EXTERNAL_LOCALE && !known.has(ticket.machine_id)) continue;
      const crew = byParent.get(ticket.parent_id);
      if (crew) crew.push(ticket.id); else byParent.set(ticket.parent_id, [ticket.id]);
    }
    return byParent;
  });
  return { of: (parentId) => crews && (crews.get(parentId) ?? []) };
}
