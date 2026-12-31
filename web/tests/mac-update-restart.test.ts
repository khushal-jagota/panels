/** Session storage does not survive the Mac app restart that finishes an update. */
import { tabStorage } from "./support/tabStorage";
import { describe, expect, it, vi } from "vitest";
import { discardRestartCopy, keepForRestart, restoreAfterRestart, type RestartCopy, type RestartCopyStore } from "../src/lib/updates/restartHandoff";
import { updateRoute } from "../src/lib/updates/route";

class MemorySession implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
function memoryCopies(): RestartCopyStore & { copies: Map<string, RestartCopy> } {
  const copies = new Map<string, RestartCopy>();
  return {
    copies,
    async read(scope) { return copies.get(scope) ?? null; },
    async put(copy) { copies.set(copy.scope, structuredClone(copy)); },
    async take(scope) { const copy = copies.get(scope) ?? null; copies.delete(scope); return copy; },
  };
}

describe("Mac app restart handoff", () => {
  // The composer can open before navigation identifies the home, on both launches.
  it("saves without navigation and restores the draft and file once the home arrives", async () => {
    vi.resetModules();
    tabStorage();
    vi.stubGlobal("document", { querySelector: () => ({content: "https://home"}) });
    vi.stubGlobal("localStorage", new MemorySession());
    const copies = memoryCopies();
    const launch = async () => {
      const { indexedRestartCopies } = await import("../src/lib/updates/restartHandoff");
      Object.assign(indexedRestartCopies, copies);
      const handoff = await import("../src/lib/updates/handoff");
      handoff.restoreUpdateHandoff();
      return handoff;
    };
    const first = await launch();
    const earlier = JSON.stringify({ id: "before", words: "Before reload", files: [] });
    // A later version saved this one under its new name. The home then went back to this version.
    sessionStorage.setItem("regularstaff.pending-draft:owner:manager:team", earlier);
    const { bringEntriesBack } = await import("../src/lib/savedEntries");
    bringEntriesBack(sessionStorage);
    sessionStorage.setItem("panels.pending-draft:owner:chief", earlier);
    await first.prepareUpdateScreenReplacement(false);
    const key = "owner:chief";
    const { saveDraft } = await import("../src/lib/outbox/drafts");
    const { rememberAttachmentFile } = await import("../src/lib/outbox/files");
    const attachment = { fileKey: "one", fileName: "note.txt", file: new File(["proof"], "note.txt"),
      phase: "interrupted" } as Parameters<typeof rememberAttachmentFile>[0];
    rememberAttachmentFile(attachment);
    void saveDraft(key, { words: "Check the note", files: [attachment] });
    await first.prepareUpdateScreenReplacement(true);

    vi.resetModules();
    vi.stubGlobal("sessionStorage", new MemorySession());
    await launch();
    const drafts = await import("../src/lib/outbox/drafts");
    const opened = drafts.openDraft(key);
    const { selectMessageHome } = await import("../src/lib/outbox/storage");
    selectMessageHome("proof");
    await opened;
    await drafts.openDraft("owner:manager:team");
    expect(drafts.draftWords.get("owner:manager:team")).toBe("Before reload");
    expect(drafts.draftWords.get(key)).toBe("Check the note");
    expect(await drafts.draftFiles.get(key)?.[0]?.file?.text()).toBe("proof");
    expect(copies.copies.size).toBe(0);
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // Risk: a draft, an unsent message or the id that finds saved writes is lost in the restart.
  it("carries edits and handoff ids to the new session once, and nothing else", async () => {
    tabStorage();
    const before = new MemorySession();
    before.setItem("panels.restart-fields", JSON.stringify(["panels.update-session:https://home", "panels.update-fields:https://home"]));
    const { moveEntries } = await import("../src/lib/outbox/move");
    const edit = { words: "Check the invoice", files: [{fileKey:"one",fileName:"invoice.pdf", uploadId:"ready", phase:"ready"}],
      operationId:"withdraw-once", messageId:"message", conversationId:"chat", heldPromptId:"held" };
    const source: [string,string][] = [['panels.held-edit:["owner:chief","chat"]', JSON.stringify(edit)]];
    await moveEntries(source);
    before.setItem("password", "private");

    before.setItem("panels:composer-draft:owner:chief", "half a thought");
    before.setItem("panels.sent-messages.owner:chief", "[]");
    before.setItem("panels.update-session:https://home", "write-session");
    before.setItem("panels.attachment-update-session:https://home", "file-session");
    before.setItem("panels.update-fields:https://home", "[{\"value\":\"edited\"}]");
    before.setItem("panels:review-decision:t1", "kept in this tab only");
    const copies = memoryCopies();
    await keepForRestart(before, copies, "https://home", 1_000);

    const after = new MemorySession();
    after.setItem("panels:composer-draft:owner:chief", "typed after the restart");
    expect(await restoreAfterRestart(after, copies, "https://home", 2_000)).toBe(2);
    vi.resetModules();
    vi.stubGlobal("sessionStorage", after);
    const {savedEdit,saveDraft} = await import("../src/lib/outbox/drafts");
    const resumed = (await savedEdit("owner:chief"))!;
    expect(resumed).toEqual(edit);
    const { withdrawEdit } = await import("../src/lib/conversation/sentMessages/heldEdit");
    const withdraw = vi.fn(async () => true);
    await Promise.all([withdrawEdit(resumed, withdraw), withdrawEdit(resumed, withdraw)]);
    expect(withdraw).toHaveBeenCalledExactlyOnceWith("held", "withdraw-once");
    await saveDraft("owner:chief", {edit:undefined, words:resumed.words, files:resumed.files});
    window.dispatchEvent(new Event("pagehide"));
    await moveEntries(source);
    vi.resetModules();
    const restarted = await import("../src/lib/outbox/drafts");
    expect(await restarted.savedEdit("owner:chief")).toBeUndefined();
    expect(restarted.draftWords.get("owner:chief")).toBe(edit.words);
    expect(restarted.draftFiles.get("owner:chief")).toMatchObject([{fileName:"invoice.pdf", uploadId:"ready"}]);
    const { list } = await import("../src/lib/outbox/storage");
    expect(await list(restarted.draftPrefix("owner:chief"))).toHaveLength(1);
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const oldDraft: [string, string][] = [["panels:composer-draft:owner:manager:team", "Check the schedule"]];
    await moveEntries(oldDraft);
    await moveEntries(oldDraft);
    expect(await list(restarted.draftPrefix("owner:manager:team"))).toHaveLength(1);
    expect(after.getItem("password")).toBeNull();
    expect(after.getItem("panels:composer-draft:owner:chief")).toBe("typed after the restart");
    expect(after.getItem("panels.update-session:https://home")).toBe("write-session");
    expect(after.getItem("panels.attachment-update-session:https://home")).toBeNull();
    expect(after.getItem("panels.update-fields:https://home")).toBe("[{\"value\":\"edited\"}]");
    expect(after.getItem("panels:review-decision:t1")).toBeNull();
    expect(copies.copies.size).toBe(0);
  });

  // Risk: an update that stopped without a restart leaves a copy that a later launch restores
  // over edits that were since sent or cleared.
  it("discards the copy in the same session, after a cancelled update and after a day", async () => {
    const session = new MemorySession();
    session.setItem("panels:composer-draft:owner:chief", "draft");
    const copies = memoryCopies();
    await keepForRestart(session, copies, "https://home", 1_000);
    session.removeItem("panels:composer-draft:owner:chief");
    expect(await restoreAfterRestart(session, copies, "https://home", 2_000)).toBe(0);
    expect(session.getItem("panels:composer-draft:owner:chief")).toBeNull();
    expect(copies.copies.size).toBe(0);

    await keepForRestart(session, copies, "https://home", 1_000);
    await discardRestartCopy(session, copies, "https://home");
    expect(await restoreAfterRestart(new MemorySession(), copies, "https://home", 2_000)).toBe(0);

    await keepForRestart(session, copies, "https://home", 1_000);
    expect(await restoreAfterRestart(new MemorySession(), copies, "https://home", 1_000 + 24 * 60 * 60 * 1000)).toBe(0);
  });

  it("refuses to report a copy that was not written", async () => {
    const session = new MemorySession();
    const failing: RestartCopyStore = { read: async () => null, put: async () => { throw new Error("disk full"); }, take: async () => null };
    await expect(keepForRestart(session, failing, "https://home")).rejects.toThrow("disk full");
  });
});

describe("Update press route", () => {
  // Risk: a failed bridge call silently sent the Mac app's press to the web install.
  it("keeps a failed bridge call in the Mac app and leaves browsers on the web install", async () => {
    expect(await updateRoute(undefined)).toBe("web");
    expect(await updateRoute({ supportsDesktopUpdate: async () => false })).toBe("web");
    expect(await updateRoute({ supportsDesktopUpdate: async () => true })).toBe("native");
    expect(await updateRoute({ macUpdateAvailable: async () => true })).toBe("native");
    expect(await updateRoute({ supportsDesktopUpdate: async () => { throw new Error("bridge closed"); } })).toBe("bridge_failed");
  });
});
