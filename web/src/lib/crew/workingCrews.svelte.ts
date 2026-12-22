import { createQueries } from "@tanstack/svelte-query";
import type { ViewWorkingTicket } from "../navigation/contracts";
import { queries } from "../queryCatalogue";
import { EXTERNAL_LOCALE, machineActivityKnown } from "../ticketMachines";

/** The IDs of the Tickets that work now, for each card: the one source for the figures, the words and
 *  the preview, so that they always agree. While the server is lost, each crew stays as it was. The
 *  same holds until a machine answers for the first time. Null means that nothing is known yet.
 *  A Ticket whose machine is away has an unknown state, so it does not count (MachineActivityMark). */
export function workingCrews(source: () => readonly ViewWorkingTicket[] | null): { of: (parentId: string) => string[] | null } {
  const machines = $derived([...new Set((source() ?? []).filter((ticket) => ticket.locale === EXTERNAL_LOCALE).map((ticket) => ticket.machine_id))]);
  // Each answer carries its machine's ID, because the answers follow a new list of machines one step later.
  // They stand in one object: the library throws when a result array gets shorter by two or more.
  const health = createQueries(() => {
    const ids = machines;
    return {
      queries: ids.map((id) => ({ ...queries.executorHealth(id), refetchInterval: false as const })),
      combine: (answers) => ({ machines: new Map(answers.map((answer, index) => [ids[index], { pending: answer.isPending, present: !answer.isError && machineActivityKnown(answer.data) }])) }),
    };
  });
  let last: Map<string, string[] | null> | null = null;
  const crews = $derived.by(() => {
    const tickets = source();
    if (!tickets) return last;
    const next = new Map<string, string[] | null>(), waiting = new Set<string>();
    for (const ticket of tickets) {
      if (ticket.locale === EXTERNAL_LOCALE) {
        const answer = health.machines.get(ticket.machine_id);
        if (!answer || answer.pending) waiting.add(ticket.parent_id);
        if (!answer?.present) continue;
      }
      const crew = next.get(ticket.parent_id);
      if (crew) crew.push(ticket.id); else next.set(ticket.parent_id, [ticket.id]);
    }
    for (const parent of waiting) next.set(parent, last ? last.has(parent) ? last.get(parent)! : [] : null);
    return last = next;
  });
  return { of: (parentId) => crews && (crews.has(parentId) ? crews.get(parentId)! : []) };
}
