import type { NavigationRecord, ViewRecord } from '../../shared/navigation.ts';
import type { Fact, Key } from './contracts.ts';
import type { TicketNeed } from '../../tickets/contracts.ts';
import { compact } from '../logic/json.ts';
import {
  TICKET_GROUPS,
  NEED_BY_GROUP,
  decide_ticket_presentation,
  ticket_actions,
  ticketIsTerminal,
  type TicketPresentation as SharedTicketPresentation,
} from '../../tickets/logic/status_presentation.ts';
import { VIEW_CONFIG } from './configuration.ts';
export const GROUPS = TICKET_GROUPS;
export function sectionKey(
  section: string,
  owner: Key | null,
  group = 'all',
  childFilter = 'all',
): string {
  return compact([section, owner, group, childFilter]);
}
/**
 * What waits travels only on `GET /api/review/queue` to spare view record budgets, but the
 * change digest keeps them so changes still update.
 */
export function project(
  record: NavigationRecord,
  settledOnly = false,
  withPendingAsk = false,
): ViewRecord {
  const value: Fact = { ...record.value };
  const { kind, id } = record;
  if (settledOnly && kind === 'manager' && value.settled) {
    return {
      kind,
      id,
      value: Object.fromEntries(
        ['title', 'created_at', 'updated_at', 'settled', 'conversation_id'].map((name) => [
          name,
          value[name],
        ]),
      ),
    } as ViewRecord;
  }
  if (kind === 'conversation') {
    return {
      kind,
      id,
      value: Object.fromEntries(
        [
          'owner_read_through_sequence',
          'first_unread_owner_message_at',
          'latest_ask_at',
          'latest_owner_message_sequence',
          ...(withPendingAsk
            ? [
                'pending_ask',
                'pending_ask_identity',
                'asks_in_review',
                'waiting_messages',
                'waiting_asks',
              ]
            : []),
          'attention',
        ].map((name) => [name, value[name]]),
      ),
    } as ViewRecord;
  }
  if (kind === 'ticket' || kind === 'manager') {
    value.recap = projectRecap(value);
  }
  return { kind, id, value } as ViewRecord;
}
export function projectRecap(value: Fact): string {
  const recap = String(value.recap ?? '');
  return Buffer.byteLength(recap) > VIEW_CONFIG.inline_recap_bytes
    ? String(value.recap_preview ?? '')
    : recap;
}
export type TicketPresentation = SharedTicketPresentation & {
  needs: TicketNeed;
  awaiting_reply: boolean;
  awaiting_answer: boolean;
};
export { ticketIsTerminal };
export function ticket_presentation(
  value: Fact,
  attention: Fact | null,
  parentSettled = false,
): TicketPresentation {
  const { need, ...presentation } = decide_ticket_presentation(value, attention, parentSettled);
  return { ...presentation, needs: NEED_BY_GROUP[need] };
}
export function eligibleForOwnerReview(value: Fact, parentSettled: boolean): boolean {
  return (
    ticket_actions(value, parentSettled).review_proposal &&
    value.gating_field != null &&
    value.proposal_field != null &&
    value.proposal_created_at != null
  );
}
export function reviewPartIsLive(
  kind: string,
  owner: Fact,
  parentSettled = false,
  part: 'message' | 'request' = 'message',
): boolean {
  if (kind === 'ticket') {
    const actions = ticket_actions(owner, parentSettled);
    return part === 'message' ? actions.review_messages : actions.review_requests;
  }
  return kind !== 'manager' || !owner.settled;
}
