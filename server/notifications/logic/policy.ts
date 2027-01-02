import { CHIEF_LABEL } from '../../shared/identity.ts';
import { USER_PERMISSION, USER_ANSWER } from '../../tickets/logic/status_presentation.ts';
import { NOTIFICATION_DESTINATIONS, ticket_destination } from './destinations.ts';
import type { AttentionEdge, NotificationIntent } from '../contracts.ts';
import { NOTIFICATION_TYPE_BY_ID } from '../contracts.ts';
import { notification_label } from './preview.ts';
const REASONS: Record<string, string> = {
  awaiting_reply: 'has a message for you',
  awaiting_approval: 'is ready for your review',
  assigned: 'is with you',
  errored: 'is stuck',
};
export function subject_destination(subject: { kind: string; id: string }): string {
  if (subject.kind === 'ticket') return ticket_destination(subject.id);
  return subject.kind === 'chief'
    ? NOTIFICATION_DESTINATIONS.exact.chief
    : `${NOTIFICATION_DESTINATIONS.prefixes.workspace}manager/${subject.id}`;
}
export function decide_notification(
  edge: AttentionEdge,
  options: { enabled: boolean; urgent?: boolean },
): NotificationIntent | null {
  if (!NOTIFICATION_TYPE_BY_ID.has(edge.key.notification_type))
    throw new Error(`unknown notification type: ${edge.key.notification_type}`);
  const kind = edge.subject.kind;
  if (!['ticket', 'chief', 'manager'].includes(kind))
    throw new Error(`unknown notification subject kind: ${kind}`);
  if (!options.enabled) return null;
  const message = edge.key.notification_type === 'awaiting_reply' ? edge.message : null;
  const question = edge.permission ? USER_PERMISSION : USER_ANSWER;
  const reason =
    edge.key.notification_type === 'awaiting_answer'
      ? question[0].toLowerCase() + question.slice(1)
      : REASONS[edge.key.notification_type];
  const approval = edge.key.notification_type === 'awaiting_approval' && edge.stage_label != null;
  return {
    title: message
      ? kind === 'chief'
        ? CHIEF_LABEL
        : message.sender_label
      : approval
        ? notification_label(edge.subject_label)
        : edge.action || 'Regular Staff',
    body: message
      ? message.preview
      : approval
        ? `${edge.stage_label} is ready for your review.`
        : `${notification_label(edge.subject_label)} ${reason}.`,
    ...(options.urgent ? { urgent: true } : {}),
    reply: message?.reply ?? null,
    route: subject_destination(edge.subject),
    tag: kind === 'chief' ? 'panels-agent-chief_of_staff' : `panels-${kind}-${edge.subject.id}`,
  };
}
