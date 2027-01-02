// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { tabStorage } from "./support/tabStorage";

it("adds a story suggestion after the saved draft has returned and keeps the words literal", async () => {
  tabStorage();
  const key = "owner:chief";
  const { saveDraft } = await import("../src/lib/outbox/drafts");
  await saveDraft(key, { words: "Already typed." });
  window.dispatchEvent(new Event("pagehide"));
  vi.resetModules();

  const { askTheBoss } = await import("../src/lib/conversation/askTheBoss");
  const { textDraft } = await import("../src/lib/conversation/composerDraft");
  const open = vi.fn();
  const words = "<b>Tea & coffee</b> + 1? #today";
  askTheBoss("#/ask-the-boss?words=" + encodeURIComponent(words), open);
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith("#/workspace/chief-of-staff"));
  expect(textDraft(key).text).toBe("Already typed.\n\n" + words);
});
