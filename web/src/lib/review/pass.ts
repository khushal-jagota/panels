import type { StaffOwner } from '../avatars/avatars.svelte';
import type { ShortcutId } from '../keyboard/shortcuts';
import { MEMORY_NAME } from '../memory/memory';
import type { NavigationReviewItem } from '../types';

export const REVIEW_PASS_CONTEXT = Symbol('review-pass');
/** `phoneLabel` is the shorter label a phone's top line shows, so the card's owner keeps its room. */
export type ReviewPassAction = { label: string; phoneLabel?: string; shortcut: ShortcutId; run: () => void; disabled: boolean };
/** Refresh, while the open queue is out of date. */
export type ReviewRefreshAction = { run: () => void; busy: boolean; disabled: boolean };
export type ReviewPassContext = { action: () => ReviewPassAction | null; refresh: () => ReviewRefreshAction | null };

/** Review's top line place: whose work the shown card is. */
export const REVIEW_PLACE_CONTEXT = Symbol('review-place');
export type ReviewPlaceContext = { facts: () => string[]; owner: () => StaffOwner | null };

/** A card's place is its owner: a Ticket's Manager (the Chief for a Chief Ticket), or the Manager
 *  or Chief whose conversation it is. That card's title is already the owner's name. Without a
 *  card, or before the Ticket's Manager is known, the place is "Review". */
export function reviewPlaceOwner(item: NavigationReviewItem | null, mastheads: ReadonlyMap<string, { managerOwner: StaffOwner }> | undefined): StaffOwner | null {
  if (!item || item.review_item_type === 'claims') return null;
  if (item.review_item_type !== 'ticket' && item.owner_kind !== 'ticket') {
    if (item.owner_kind === 'chief') return { kind: 'chief' };
    return 'owner_id' in item && item.owner_kind === 'manager' ? { kind: 'manager', id: item.owner_id } : null;
  }
  return mastheads?.get(item.review_item_type === 'ticket' ? item.ticket_id : item.owner_id)?.managerOwner ?? null;
}
export function reviewPlaceFacts(item: NavigationReviewItem | null, mastheads: ReadonlyMap<string, { manager: string }> | undefined): string[] {
  if (!item) return ['Review'];
  if (item.review_item_type === 'claims') return [MEMORY_NAME];
  if (item.review_item_type !== 'ticket' && item.owner_kind !== 'ticket') return [item.title];
  const manager = mastheads?.get(item.review_item_type === 'ticket' ? item.ticket_id : item.owner_id)?.manager;
  return manager ? [manager] : ['Review'];
}
