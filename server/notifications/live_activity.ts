import type { ReadSql } from '../core/database/contracts.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';

import type { ReviewCardSummary } from './contracts.ts';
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
