import type { Principal } from '../core/contracts.ts';

export type NeedKind =
  | 'step_opener'
  | 'review_notice'
  | 'error_alert'
  | 'memory_notice'
  | 'source_failure_notice'
  | 'schedule_wake'
  | 'schedule_failure'
  | 'watch_notice'
  | 'delivery_failure_notice'
  | 'assignment_notice'
  | 'completion_notice'
  | 'first_message'
  | 'check_result';

/** A done need row must stay while its key is still derived, or its notice repeats. */
export type NeedState = 'open' | 'in_flight' | 'done' | 'stopping';

export const DERIVED_KINDS: readonly NeedKind[] = [
  'step_opener',
  'review_notice',
  'error_alert',
  'memory_notice',
];

export interface DerivedNeed {
  readonly need_key: string;
  readonly kind: NeedKind;
  readonly recipient: Principal;
  readonly summary: string | null;
}

export interface NoticeRecipient {
  readonly kind: 'chief' | 'manager' | 'ticket' | 'reviewer';
  readonly id: string;
}

export const NOTICE_SUBMISSION_PREFIX = 'notice_';
