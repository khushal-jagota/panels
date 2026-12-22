import { USER_PERMISSION, USER_ANSWER } from '../../tickets/logic/status_presentation.ts';
import { NOTIFICATION_DESTINATIONS, ticket_destination } from './destinations.ts';
import type { AttentionEdge, NotificationIntent } from '../contracts.ts';
import { NOTIFICATION_TYPE_BY_ID } from '../contracts.ts';
import { notification_label } from './preview.ts';
const REASONS: Record<string, string> = {
  awaiting_reply: 'has a message for the User',
  awaiting_answer: USER_ANSWER[0].toLowerCase() + USER_ANSWER.slice(1),
  awaiting_approval: 'needs User review',
  assigned: 'has a Paired stage',
  errored: 'has an error',
};
export function decide_notification(
  edge: AttentionEdge,
  options: { enabled: boolean },
): NotificationIntent | null {
  if (!NOTIFICATION_TYPE_BY_ID.has(edge.key.notification_type))
    throw new Error(`unknown notification type: ${edge.key.notification_type}`);
  const kind = edge.subject.kind;
  if (!['ticket', 'chief', 'manager'].includes(kind))
    throw new Error(`unknown notification subject kind: ${kind}`);
  if (!options.enabled) return null;
  const message = edge.key.notification_type === 'awaiting_reply' ? edge.message : null;
  const permission = edge.key.notification_type === 'awaiting_answer' && edge.permission;
  const approval = edge.key.notification_type === 'awaiting_approval' && edge.stage_label != null;
  return {
    title: message
      ? kind === 'chief'
        ? 'The Boss'
        : message.sender_label
      : approval || permission
        ? notification_label(edge.subject_label)
        : 'Regular Staff',
    body: message
      ? message.preview
      : approval
        ? `${edge.stage_label} needs User review.`
        : permission
          ? USER_PERMISSION
          : `${notification_label(edge.subject_label)} ${REASONS[edge.key.notification_type]}.`,
    reply: message?.reply ?? null,
    route:
      kind === 'ticket'
        ? ticket_destination(edge.subject.id)
        : kind === 'chief'
          ? NOTIFICATION_DESTINATIONS.exact.chief
          : `${NOTIFICATION_DESTINATIONS.prefixes.workspace}manager/${edge.subject.id}`,
    tag: kind === 'chief' ? 'panels-agent-chief_of_staff' : `panels-${kind}-${edge.subject.id}`,
  };
}
