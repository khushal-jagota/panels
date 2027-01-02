import { openDraft } from "../outbox/drafts";
import { workspaceAddress } from "../workspaceAddress";
import { messageDraftKey, textDraft } from "./composerDraft";

// Only the sealed frame's direct press can add words. Never interpret a location change as a press.
export function askTheBoss(hash: string, open: (hash: string) => void): boolean {
  const prefix = "#/ask-the-boss?";
  if (!hash.startsWith(prefix)) return false;
  const words = new URLSearchParams(hash.slice(prefix.length)).get("words");
  if (words) {
    const key = messageDraftKey({ kind: "chief", id: "chief" });
    void openDraft(key).then(() => {
      const draft = textDraft(key);
      draft.text = draft.text ? draft.text + "\n\n" + words : words;
      open(workspaceAddress({ kind: "chief" }));
    });
  }
  return true;
}
