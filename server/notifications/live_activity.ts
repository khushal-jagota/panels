import type { ReadSql } from '../core/database/contracts.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';

import type { LiveActivityPlan, ReviewCardSummary } from './contracts.ts';
import { LIVE_ACTIVITY_ATTRIBUTES_TYPE } from './config.ts';
export { plan_live_activity } from './logic/live_activity.ts';
export { LIVE_ACTIVITY_LIFETIME_SECONDS } from './config.ts';
export type { ActivityDeviceState } from './contracts.ts';

/**
 * Return null when the queue is unavailable, because an unknown queue must never read as clear.
 */
export function read_review_cards(sql: ReadSql): ReviewCardSummary[] | null {
  const queue = read_review_queue(sql);
  if (!queue.available) return null;
  const cards: ReviewCardSummary[] = [];
  for (const entry of queue.entries) {
    if (entry.kind === 'ticket') {
      const base = `ticket:${entry.id}`;
      if (entry.proposal)
        cards.push({
          key: `${base}:proposal`,
          title: entry.title,
          skipped: entry.proposal.skipped,
        });
      for (const message of entry.messages)
        cards.push({
          key: `${base}:message:${message.conversation_id}`,
          title: entry.title,
          skipped: message.skipped,
        });
      if (entry.ask)
        cards.push({ key: `${base}:question`, title: entry.title, skipped: entry.ask.skipped });
    } else {
      const base = `${entry.owner_kind}:${entry.owner_id}`;
      if (entry.message)
        cards.push({ key: `${base}:message:`, title: entry.title, skipped: entry.message.skipped });
      if (entry.ask)
        cards.push({ key: `${base}:question`, title: entry.title, skipped: entry.ask.skipped });
    }
  }
  return cards;
}

/** Apple requires an alert for a Live Activity start; updates and ends carry none. */
export function live_activity_payload(plan: LiveActivityPlan, now: number): Buffer {
  const aps: Record<string, unknown> = {
    timestamp: now,
    event: plan.kind,
    'content-state': plan.content,
  };
  if (plan.kind === 'start') {
    aps['attributes-type'] = LIVE_ACTIVITY_ATTRIBUTES_TYPE;
    aps.attributes = { generation: plan.generation };
    aps.alert = { title: 'Review', body: 'Ready to review.' };
    aps['input-push-token'] = 1;
  }
  if (plan.kind === 'end') aps['dismissal-date'] = now - 1;
  return Buffer.from(JSON.stringify({ aps }));
}
