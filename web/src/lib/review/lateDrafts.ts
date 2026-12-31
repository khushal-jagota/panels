import { messageDraftKey, textDraft } from "../conversation/composerDraft";
import { openAttachmentDraft, publishAttachmentDraft, withMissingUploads } from "../conversation/attachmentUploads/uploads";
import { gatherLateVoiceNotes } from "../conversation/voiceNotes.svelte";
import { isReviewReplyOpen } from "./replyComposer.svelte";
import type { SendOwner } from "../conversation/ownerSend";
import { lateDraftKey, lateDraftKeys, openDraft } from "../outbox/drafts";

/** The words and files of late message cards that are gone move to the owner's own draft, and their
 *  saved recordings show there. `live` names the cards that are on screen. */
export function gatherLateDrafts(owner: SendOwner, live: readonly number[]): Promise<void> {
  const key = messageDraftKey(owner);
  return recoverChatDraft(key, live.map((after) => lateDraftKey(key, after)));
}

export async function recoverChatDraft(key: string, kept: readonly string[] = []): Promise<void> {
  void gatherLateVoiceNotes(key, kept).catch(() => undefined);
  for (const late of await lateDraftKeys(key)) {
    if (kept.includes(late)) continue;
    await Promise.all([openDraft(late), openDraft(key)]);
    // A reply can open in this tab while the chat reads its drafts, or its words can be on their way out.
    if (isReviewReplyOpen(late)) continue;
    const from = textDraft(late), to = textDraft(key);
    const files = openAttachmentDraft(late);
    if (from.text) {
      to.text = [to.text, from.text].filter(Boolean).join("\n\n");
      from.text = "";
    }
    if (files.length) {
      publishAttachmentDraft(key, withMissingUploads(openAttachmentDraft(key), files));
      publishAttachmentDraft(late, []);
    }
  }
}
