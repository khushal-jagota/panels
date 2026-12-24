import type { PrincipalValue } from '../shared/identity.ts';
import { staffReviewLabel } from '../tickets/logic/status_presentation.ts';
import { AGENT_STATUS_WORDS } from '../tickets/logic/agent_status_words.ts';
import { numeric_value } from '../core/http/numeric_json.ts';
import { TICKET_NEEDS, type TicketNeed } from '../tickets/contracts.ts';

const NEED_LABELS: Partial<Record<TicketNeed, string>> = {
  owner_approval: AGENT_STATUS_WORDS.user_review,
  owner_answer: AGENT_STATUS_WORDS.user_answer,
  agent_approval: AGENT_STATUS_WORDS.manager_review,
  owner_stage: AGENT_STATUS_WORDS.paired,
  backlog: AGENT_STATUS_WORDS.backlogged,
  owner_reply: AGENT_STATUS_WORDS.user_reply,
};
export function need_display(need: unknown, reviewer?: PrincipalValue | null): string {
  const word = String(need);
  if (word === 'agent_approval' && reviewer) return staffReviewLabel(reviewer);
  // The wire need 'working' includes an idle Worker whose step is still out.
  if (word === 'working') return AGENT_STATUS_WORDS.worker_owned;
  return NEED_LABELS[word as TicketNeed] ?? word;
}
const SETTLED: readonly string[] = ['backlog', 'done'];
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
