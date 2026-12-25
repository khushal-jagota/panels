/** The parts of the open Ticket card. The parts that came in together are one group. */
export interface Arrivals {
  ticketId: string;
  groups: string[][];
}

/** Every part that is new since the last call goes below the parts that are already there. */
export function withArrivals(before: Arrivals | null, ticketId: string, parts: string[]): Arrivals {
  const stood = before?.ticketId === ticketId ? before.groups : [];
  const known = new Set(stood.flat());
  const groups = [
    ...stood.map((group) => group.filter((part) => parts.includes(part))),
    parts.filter((part) => !known.has(part)),
  ];
  return { ticketId, groups: groups.filter((group) => group.length > 0) };
}
