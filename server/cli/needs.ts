/** The display form of the need word. This is the only place the CLI words a need. */
import {
  WORKER_STATUS_LABEL,
  USER_REVIEW,
  USER_ANSWER,
  MANAGER_REVIEW,
} from '../tickets/logic/status_presentation.ts';
import { numeric_value } from '../core/http/numeric_json.ts';
import { TICKET_NEEDS, type TicketNeed } from '../tickets/contracts.ts';

const NEED_LABELS: Partial<Record<TicketNeed, string>> = {
  owner_approval: USER_REVIEW,
  owner_answer: USER_ANSWER,
  agent_approval: MANAGER_REVIEW,
  owner_stage: 'Paired',
  backlog: 'Backlogged',
  owner_reply: 'Needs User reply',
};
export function need_display(need: unknown): string {
  const word = String(need);
  // The wire need 'working' includes an idle Worker whose step is still out.
  if (word === 'working') return WORKER_STATUS_LABEL;
  return NEED_LABELS[word as TicketNeed] ?? word;
}
const SETTLED: readonly string[] = ['backlog', 'done'];
/** `2 working, 1 Needs User review; 9 Backlogged, 104 done`, or `no Tickets`. */
export function need_counts_display(counts: unknown): string {
  const table = (counts ?? {}) as Record<string, unknown>;
  const entry = (need: string) => {
    const count = numeric_value(table[need] as never) ?? 0;
    return count ? `${count} ${need_display(need)}` : null;
  };
  const live = TICKET_NEEDS.filter((need) => !SETTLED.includes(need))
    .map(entry)
    .filter(Boolean);
  const settled = SETTLED.map(entry).filter(Boolean);
  const groups = [live.join(', '), settled.join(', ')].filter(Boolean);
  return groups.length ? groups.join('; ') : 'no Tickets';
}
