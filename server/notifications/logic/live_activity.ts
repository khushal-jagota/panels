import { notification_label } from './preview.ts';
import type {
  ActivityDeviceState,
  LiveActivityPlan,
  ReviewCardSummary,
  ReviewActivityContent,
  PhoneReviewActivity,
} from '../contracts.ts';
import {
  LIVE_ACTIVITY_GENERATION_AHEAD_SECONDS,
  LIVE_ACTIVITY_LIFETIME_SECONDS,
  LIVE_ACTIVITY_RETRY_SECONDS,
} from '../config.ts';

/** False for a number that no home with a correct clock gives. A next card needs a higher one. */
export const is_possible_generation = (generation: number, now: number): boolean =>
  generation <= (now + LIVE_ACTIVITY_GENERATION_AHEAD_SECONDS) * 1000;

/** Callback order never establishes which activity is newer. */
export function newest_review_activity(
  activities: readonly PhoneReviewActivity[],
): PhoneReviewActivity | null {
  const newest =
    [...activities].sort(
      (a, b) =>
        (b.generation ?? -1) - (a.generation ?? -1) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )[0] ?? null;
  return newest?.state === 'active' || newest?.state === 'stale' || newest?.state === 'pending'
    ? newest
    : null;
}

export function shown_card(card: ReviewCardSummary): string {
  return card.skipped ? `${card.key}:skipped` : card.key;
}

export function plan_live_activity(
  device: ActivityDeviceState,
  cards: readonly ReviewCardSummary[],
  now: number,
): LiveActivityPlan | null {
  if (device.pending_attempt_id !== null) return null;
  if (device.last_attempt_at !== null && now - device.last_attempt_at < LIVE_ACTIVITY_RETRY_SECONDS)
    return null;
  const generation = is_possible_generation(device.generation, now) ? device.generation : 0;
  // An end waits only for the answer to an earlier end. The service permits 50 ends above the limit
  // that holds back an update.
  const waits = device.next_attempt_at !== null && now < device.next_attempt_at;
  const content: ReviewActivityContent = {
    count: cards.length,
    skipped: cards.filter((card) => card.skipped).length,
  };
  if (device.update_token !== null) {
    if (
      !cards.length ||
      device.phase === 'ending' ||
      (device.started_at !== null && now - device.started_at >= LIVE_ACTIVITY_LIFETIME_SECONDS)
    )
      return device.phase === 'ending' && waits
        ? null
        : { kind: 'end', token: device.update_token, content, generation };
    if (waits) return null;
    const known = device.last_cards;
    const shown = cards.map(shown_card);
    if (
      known !== null &&
      known.length === shown.length &&
      shown.every((key) => known.includes(key))
    )
      return null;
    const added =
      known === null ? [] : cards.filter((card) => !card.skipped && !known.includes(card.key));
    const arrived = added.at(-1);
    if (arrived) content.arrivedTitle = notification_label(arrived.title);
    return { kind: 'update', token: device.update_token, content, generation };
  }
  if (
    !waits &&
    cards.length &&
    device.can_start &&
    device.phase === 'clear' &&
    device.push_to_start_token !== null
  )
    return {
      kind: 'start',
      token: device.push_to_start_token,
      content,
      generation: Math.max(now * 1000, generation + 1),
    };
  return null;
}
