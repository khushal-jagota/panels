import type { NavigationReviewItem } from '../navigation/contracts';
import { workspaceAddress } from '../workspaceAddress';
import { reviewAskHref } from './asks';
import { reviewMessageHref } from './messages';

/** The claims have no page of their own. */
export function reviewItemHref(item: NavigationReviewItem): string | null {
  if (item.review_item_type === 'claims') return null;
  if (item.review_item_type === 'ticket') return workspaceAddress({ kind: 'ticket', id: item.ticket_id });
  return item.review_item_type === 'ask' ? reviewAskHref(item) : reviewMessageHref(item);
}
