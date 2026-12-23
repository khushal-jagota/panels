import { keepField } from "../updates/restartHandoff";
import { draftWords as edits, isMessageDraft, openDraft, saveDraft } from "../outbox/drafts";
import { readConversationSessionValue } from "./managerPersistence";
import type { SendOwner } from "./ownerSend";

/**
 * Drafts live outside the component that draws them, because a remount, reload or pane rebuild
 * would otherwise lose words that were never sent.
 */
const PREFIX = "panels:composer-draft:";

export function readComposerDraft(key: string): string {
  if (isMessageDraft(key)) { void openDraft(key).catch(() => undefined); return edits.get(key) ?? ""; }
  try {
    return readConversationSessionValue(PREFIX, key) ?? "";
  } catch {
    return "";
  }
}

export function writeComposerDraft(key: string, text: string): boolean {
  if (isMessageDraft(key)) { void saveDraft(key, { words: text }); return true; }
  try {
    if (text === "") window.sessionStorage.removeItem(PREFIX + key);
    else if (key.startsWith("proposal:") || key.startsWith("structured-answer:")) keepField(PREFIX + key, text);
    else window.sessionStorage.setItem(PREFIX + key, text);
    return true;
  } catch { return false; }
}

export function messageDraftKey(owner: SendOwner): string {
  if (owner.kind === "chief") return "owner:chief";
  return `owner:${owner.kind}:${owner.id}`;
}

export function textDraft(key: string) {
  return {
    get text(): string {
      return edits.get(key) ?? readComposerDraft(key);
    },
    set text(value: string) {
      writeComposerDraft(key, value);
      // Clearing a draft restored from storage must also notify every open editor.
      if (!value && edits.has(key)) edits.delete(key);
      else edits.set(key, value);
    },
    clearSubmitted(submitted: string) {
      if (submitted && this.text === submitted) this.text = "";
    }
  };
}
