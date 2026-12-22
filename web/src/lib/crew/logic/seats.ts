/** Who stands where. A place belongs to one Ticket: when that Ticket stops, only its figure
 *  leaves, and the next Ticket takes the first free place. */
export type Seats = readonly (string | null)[];
export type SeatChange = { place: number; ticket: string | null };

/** The changes that bring the seats to these Tickets: who leaves first, then who arrives. */
export function seatChanges(seats: Seats, tickets: readonly string[]): SeatChange[] {
  const working = new Set(tickets), seated = new Set(seats);
  const leaving = seats.flatMap((ticket, place) => ticket !== null && !working.has(ticket) ? [{ place, ticket: null }] : []);
  const after = applySeatChanges(seats, leaving);
  const free = after.flatMap((ticket, place) => ticket === null ? [place] : []);
  const arriving = tickets.filter((ticket) => !seated.has(ticket)).slice(0, free.length)
    .map((ticket, index) => ({ place: free[index], ticket }));
  return [...leaving, ...arriving];
}

export function applySeatChanges(seats: Seats, changes: readonly SeatChange[]): (string | null)[] {
  const next = [...seats];
  for (const { place, ticket } of changes) next[place] = ticket;
  return next;
}
