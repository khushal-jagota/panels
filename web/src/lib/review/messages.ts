import { readDraftPieces, saveDraftPieces } from '../outbox/draftPieces';
import type { SentMessagePiece } from '../conversation/wire';

export const draftStorageKey = (id:string) => `review-draft:${id}`;
export async function readReviewDraft(id:string) { return readDraftPieces(draftStorageKey(id)); }
export async function saveReviewDraft(id:string, content:SentMessagePiece[]):Promise<boolean> {
  return saveDraftPieces(draftStorageKey(id), content);
}
