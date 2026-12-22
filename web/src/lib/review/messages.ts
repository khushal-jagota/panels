import type { ReviewMessageItem } from '../types';
import { workspaceAddress } from '../workspaceAddress';
import { readDraftPieces, saveDraftPieces } from '../conversation/sentMessages/store';
import type { SentMessagePiece } from '../conversation/wire';

export function reviewMessageHref(item: ReviewMessageItem): string {
  const owner = item.owner_kind === 'chief' ? {kind:'chief' as const} : {kind:item.owner_kind,id:item.owner_id};
  return workspaceAddress(owner,undefined,item.conversation_id);
}
export const draftStorageKey = (id:string) => `review-draft:${id}`;
export const attemptStorageKey = (id:string) => `review-reply:${id}`;
export async function readReviewDraft(id:string) { return readDraftPieces(draftStorageKey(id)); }
export async function saveReviewDraft(id:string, content:SentMessagePiece[]):Promise<boolean> {
  return saveDraftPieces(draftStorageKey(id), content);
}
