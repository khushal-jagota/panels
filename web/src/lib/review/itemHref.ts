import type { NavigationReviewItem, ReviewMessageItem } from '../navigation/contracts';
import { workspaceAddress } from '../workspaceAddress';

type Owner = Pick<ReviewMessageItem, 'owner_kind' | 'owner_id'>;
const ownerOf = ({ owner_kind, owner_id }: Owner) =>
  owner_kind === 'chief' ? { kind: 'chief' as const } : { kind: owner_kind, id: owner_id };

export const reviewConversationHref = (item: Owner & { conversation_id: string }): string =>
  workspaceAddress(ownerOf(item), undefined, item.conversation_id);

/** The cards of the memory have no page of their own. */
export function reviewItemHref(item: NavigationReviewItem): string | null {
  if (item.review_item_type !== 'page') return null;
  const { conversation_id } = item;
  return conversation_id === null ? workspaceAddress(ownerOf(item)) : reviewConversationHref({ ...item, conversation_id });
}
