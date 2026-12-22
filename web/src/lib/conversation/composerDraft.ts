import { SvelteMap } from "svelte/reactivity";
import { readConversationSessionValue } from "./managerPersistence";
import type { SendOwner } from "./ownerSend";

/**
 * Drafts live outside the component that draws them, because a remount, reload or pane rebuild
 * would otherwise lose words that were never sent.
 */
const PREFIX = "panels:composer-draft:";

export function readComposerDraft(key: string): string {
  try {
    return readConversationSessionValue(PREFIX, key) ?? "";
  } catch {
    return "";
  }
}

export function writeComposerDraft(key: string, text: string): boolean {
  try {
    if (text === "") window.sessionStorage.removeItem(PREFIX + key);
    else window.sessionStorage.setItem(PREFIX + key, text);
    return true;
  } catch { return false; }
}

export function messageDraftKey(owner: SendOwner): string {
  if (owner.kind === "chief") return "owner:chief";
  return `owner:${owner.kind}:${owner.id}`;
}

const edits = new SvelteMap<string, string>();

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
