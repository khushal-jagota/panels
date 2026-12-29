import type { TicketWorkflowDefinition } from '../worker_types/contracts.ts';

export const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
export type Timing = {
  zone: string;
  times: string[];
  repeat: { once: string } | { weekly: (typeof weekdays)[number][] } | { daily: true };
};
export type SavedTicket = {
  input: Record<string, unknown>;
  workflow: TicketWorkflowDefinition;
  /** When creation adds instructions, keep the original preset for replay. */
  preset?: TicketWorkflowDefinition;
  reviewers: import('../tickets/contracts.ts').StageReviewers;
  supervisor: string;
  machine: string;
};
export type ScheduleResult = 'created' | 'sent' | 'skipped' | 'failed';
export interface ScheduleSummary {
  id?: string;
  paused?: boolean;
  manager_state?: 'settled' | 'archived' | null;
  name: string;
  kind: 'wake' | 'ticket';
  timing: Timing;
  next_at: number | null;
  last_at: number | null;
  result: ScheduleResult | null;
  reason: string | null;
}
export interface ScheduleDetails extends ScheduleSummary {
  note: string | null;
  ticket: SavedTicket | null;
}
export interface ScheduleGroup {
  manager: string;
  manager_id: string;
  schedules: ScheduleSummary[];
  charts?: ChartSchedule[];
}

export interface ChartSchedule {
  id: string;
  name: string;
  local_time: string;
  zone: string;
  on: boolean;
  revision: number;
  last_at: number | null;
  result: string | null;
  failed: boolean;
  ticket_title: string | null;
}
