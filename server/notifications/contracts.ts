import type { AppScheme } from '../shared/appAddress.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import { USER_REVIEW, USER_ANSWER, PAIRED, ERRORED } from '../tickets/logic/status_presentation.ts';
import type { Principal } from '../core/contracts.ts';
export const REGULAR_STAFF_NOTIFICATION_SUBJECT_KEY = 'panels';
export const BACKUP_FAILED_NOTIFICATION_TYPE = 'backup_failed';
export interface NotificationType {
  id: string;
  label: string;
  description: string;
  default_enabled: boolean;
}
export interface NotificationSubject {
  key: string;
  label: string;
  principal_kind: Principal['kind'] | null;
  notification_type_ids: readonly string[];
}
export const URGENT_SUBJECT_KEY = 'urgent';
export const URGENT_MESSAGE_TYPE = 'urgent_message';
export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  {
    id: URGENT_MESSAGE_TYPE,
    label: 'Urgent messages',
    description: 'Something breaks or is lost while it waits for you. Works when Message is off.',
    default_enabled: true,
  },
  {
    id: 'awaiting_reply',
    label: 'Message',
    description: 'A message is waiting for your reply.',
    default_enabled: true,
  },
  {
    id: 'awaiting_answer',
    label: USER_ANSWER,
    description: 'Staff have a question for you.',
    default_enabled: true,
  },
  {
    id: 'awaiting_approval',
    label: USER_REVIEW,
    description: 'Work is ready for your review.',
    default_enabled: true,
  },
  {
    id: 'assigned',
    label: PAIRED,
    description: 'You and staff work on a step together.',
    default_enabled: true,
  },
  {
    id: 'errored',
    label: ERRORED,
    description: 'A task is stuck.',
    default_enabled: true,
  },
  {
    id: 'stall_alarm',
    label: 'Stalled work',
    description: 'Regular Staff work stopped moving and needs a look.',
    default_enabled: true,
  },
  {
    id: 'backup_failed',
    label: 'Backup failed',
    description: 'A backup found damage in the database and needs a look.',
    default_enabled: true,
  },
];
export const NOTIFICATION_TYPE_BY_ID = new Map(NOTIFICATION_TYPES.map((item) => [item.id, item]));
export const NOTIFICATION_SUBJECTS: readonly NotificationSubject[] = [
  {
    key: URGENT_SUBJECT_KEY,
    label: 'Urgent',
    principal_kind: null,
    notification_type_ids: [URGENT_MESSAGE_TYPE],
  },
  {
    key: 'tickets',
    label: 'Tasks',
    principal_kind: 'ticket',
    notification_type_ids: [
      'awaiting_reply',
      'awaiting_answer',
      'awaiting_approval',
      'assigned',
      'errored',
    ],
  },
  {
    key: 'chief',
    label: CHIEF_LABEL,
    principal_kind: 'chief',
    notification_type_ids: ['awaiting_reply', 'awaiting_answer', 'errored'],
  },
  {
    key: 'managers',
    label: 'Managers',
    principal_kind: 'manager',
    notification_type_ids: ['awaiting_reply', 'awaiting_answer', 'errored'],
  },
  {
    key: 'panels',
    label: 'Regular Staff',
    principal_kind: null,
    notification_type_ids: ['stall_alarm', 'backup_failed'],
  },
];
export function notification_preference_is_valid(
  subject_key: string,
  notification_type: string,
): boolean {
  return !!NOTIFICATION_SUBJECTS.find(
    (item) => item.key === subject_key,
  )?.notification_type_ids.includes(notification_type);
}
export interface EdgeKey {
  subject_kind: string;
  subject_id: string;
  notification_type: string;
  generation: number;
}
export interface AttentionEdge {
  key: EdgeKey;
  subject: Principal;
  subject_label: string;
  occurred_at: number;
  message?: NotificationMessage | null;
  permission?: boolean;
  action?: string;
  stage_label?: string | null;
}
export interface NotificationReply {
  conversation_id: string;
  message_id: string;
  recipient_kind: string;
  recipient_id: string;
}
export interface NotificationMessage {
  sender_label: string;
  preview: string;
  reply: NotificationReply | null;
}
export interface NotificationIntent {
  button?: { label: string; url: string };
  title: string;
  body: string;
  route: string;
  tag: string;
  reply: NotificationReply | null;
  urgent?: boolean;
}
export interface PushSubscription {
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}
export interface PendingDelivery {
  edge: EdgeKey;
  subscription: PushSubscription;
  intent: NotificationIntent;
  attempts: number;
}
export interface WebPushIdentity {
  private_key: string;
  public_key: string;
}
export interface WebPushResult {
  delivered: boolean;
  expired?: boolean;
  error?: string | null;
}
export interface APNsConfig {
  key_path: string;
  key_id: string;
  team_id: string;
  bundle_ids: readonly string[];
}
export interface APNsDevice {
  device_id: string;
  device_token: string;
  bundle_id: string;
  environment: 'development' | 'production';
  registration_version: number;
  updated_at: number;
  /** Set when device_token is an address at the notification service. It locks the words. */
  message_key: string | null;
  /** The address scheme that the app on the phone names, or null for an earlier app. */
  address_scheme: AppScheme | null;
}
export interface PendingAPNsDelivery {
  edge: EdgeKey;
  device: APNsDevice;
  intent: NotificationIntent;
  attempts: number;
  created_at: number;
}
export interface APNsResult {
  status?: number;
  failure_category?: 'timeout' | 'transport' | 'rejected' | 'configuration';
  delivered: boolean;
  dead_token?: boolean;
  retryable?: boolean;
  error?: string | null;
  invalidated_at_ms?: number | null;
  /** Seconds that a card must wait. */
  retry_after?: number;
  /** The same request can never succeed. */
  malformed?: boolean;
}
export interface WebPushAdapter {
  send(
    subscription: PushSubscription,
    intent: NotificationIntent,
    identity: WebPushIdentity,
    options: { subject: string },
  ): Promise<WebPushResult>;
}
export interface LiveActivityPush {
  token: string;
  bundle_id: string;
  environment: APNsDevice['environment'];
  message_key: string | null;
  plan: LiveActivityPlan;
}
export interface APNsAdapter {
  reaches(phone: { message_key: string | null }): boolean;
  send(
    delivery: PendingAPNsDelivery,
    options: { server_url: string; now: number },
  ): Promise<APNsResult>;
  send_live_activity(push: LiveActivityPush, options: { now: number }): Promise<APNsResult>;
  close(): void | Promise<void>;
}

/**
 * The iPhone app decodes this ActivityKit wire contract, and revisions belong to a device
 * registration.
 */
export interface PhoneReviewActivity {
  id: string;
  generation: number | null;
  state: 'active' | 'stale' | 'pending' | 'ended' | 'dismissed';
}
export interface LiveActivityReport {
  push_to_start_token?: string | null;
  update_token?: string | null;
  registration_version?: number;
  revision?: number;
  observed_generation?: number;
  activities?: PhoneReviewActivity[];
  selected_activity_id?: string | null;
}
export interface ReviewCardSummary {
  key: string;
  title: string;
  skipped: boolean;
}
/** count holds every card so an iPhone build that reads only count still shows the true total. */
export interface ReviewActivityContent {
  count: number;
  skipped: number;
  arrivedTitle?: string;
}
export type LiveActivityPhase = 'unknown' | 'clear' | 'starting' | 'active' | 'ending';
export interface ActivityDeviceState {
  push_to_start_token: string | null;
  update_token: string | null;
  started_at: number | null;
  last_cards: string[] | null;
  generation: number;
  state_version: number;
  phase: LiveActivityPhase;
  can_start: boolean;
  pending_attempt_id: number | null;
  last_attempt_at: number | null;
  next_attempt_at: number | null;
}
export interface LiveActivityDevice extends ActivityDeviceState {
  device_id: string;
  bundle_id: string;
  environment: APNsDevice['environment'];
  registration_version: number;
  message_key: string | null;
}
export interface LiveActivityPlan {
  kind: 'start' | 'update' | 'end';
  token: string;
  content: ReviewActivityContent;
  generation: number;
}
export interface LiveActivityReservation {
  device_id: string;
  generation: number;
  state_version: number;
  attempt_id: number;
  registration_version: number;
  plan: LiveActivityPlan;
  cards: string[];
}
