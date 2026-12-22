/**
 * A writer reports a Ticket it will change before it writes, so the door can read that Ticket as
 * it was.
 */
interface OpenList {
  readonly ticket_ids: Set<string>;
  readonly before_first_write: (ticket_id: string) => void;
}
const open_lists: OpenList[] = [];

export function collect_changed_tickets<T>(
  before_first_write: (ticket_id: string) => void,
  work: () => T,
): {
  result: T;
  ticket_ids: ReadonlySet<string>;
} {
  const ticket_ids = new Set<string>();
  open_lists.push({ ticket_ids, before_first_write });
  try {
    return { result: work(), ticket_ids };
  } finally {
    open_lists.pop();
  }
}

/** Call before the write to `ticket_id`. */
export function record_changed_ticket(ticket_id: string): void {
  const list = open_lists.at(-1);
  if (list === undefined || list.ticket_ids.has(ticket_id)) return;
  list.before_first_write(ticket_id);
  list.ticket_ids.add(ticket_id);
}
