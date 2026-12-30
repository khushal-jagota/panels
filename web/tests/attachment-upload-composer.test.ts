import { closeDatabases, refuseDatabase, refuseFiles, tabStorage } from "./support/tabStorage";
import { queuedMessageLabel } from "../src/lib/conversation/heldPrompts";
import { recordedContent } from "../src/lib/conversation/sentMessages/parts";
import { describe, expect, it, vi } from "vitest";
import { beginComposerSend, restoreRefusedComposerSend, type ComposerDraft } from "../src/components/conversation/composer/draftTransaction";
import { AttachmentTransfers, pendingUploadsAsPieces, restoredPendingUploads, openAttachmentDraft, attachmentTransfersFor, liveAttachmentDrafts, clearAttachmentDraft } from "../src/lib/conversation/attachmentUploads/uploads";
import type { PendingAttachment, UploadDestination, AttachmentUploadAdapter, AttachmentUploadStatus } from "../src/lib/conversation/attachmentUploads/contracts";
import { ASK_FIRST_WAIT_MILLISECONDS, ASK_LONGEST_WAIT_MILLISECONDS, SentMessageLedger, UPLOAD_RETRY_WAITS_MILLISECONDS } from "../src/lib/conversation/sentMessages/ledger.svelte";
import { recallSentMessages, saveSentMessages } from "./support/outbox";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";
import type { OwnerSendBody } from "../src/lib/conversation/wire";

const destination: UploadDestination = {kind: "ticket", id: "t_video", expected_conversation_id: null};
// A real File: a video gets a local address for its first frame, which needs a Blob.
const file = Object.assign(new File(["x".repeat(100)], "recording.mp4", {type: "video/mp4"}), {privateBytes: "never persist these"});
function video(): PendingAttachment {
  return {id: 1, fileName: file.name, byteCount: 100, mediaType: file.type, destination: {...destination}, receivedBytes: 0, phase: "uploading", file};
}
function draft(attachment?: PendingAttachment, text = "captured words"): ComposerDraft {
  return {text, pendingUploads: attachment ? [attachment] : [],
    runSelection: {backendKey: "codex", model: "first-model", reasoningEffort: "high"}, compositionRevision: 3};
}
/** A composer send waiting in the ledger, as the conversation makes it. */
function entry(attachment?: PendingAttachment, messageId = "first", sentAt = 1): SentMessage {
  const attempt = beginComposerSend(draft(attachment), {backendKey: "codex", model: "first-model", reasoningEffort: "high"});
  return {messageId, restored: false, conversationId: null, content: attempt.content.filter(piece => piece.piece === "text"),
    senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: sentAt, composerAttempt: attempt,
    ...(attachment ? {uploads: [attachment]} : {}), fate: {kind: "waiting"},
    request: {conversation_id: null, sender_label: "owner", mode: "queue", sender_message_id: messageId, sent_at_unix_milliseconds: sentAt}};
}
function status(upload_id = "upload-1"): AttachmentUploadStatus {
  return {upload_id, destination, filename: file.name, byte_count: file.size, received_bytes: file.size,
    state: "ready", media_type: file.type, expires_at: 123456, error: null};
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject}; }
/** A ledger whose sends are recorded and accepted. */
function ledgerSending(key: string, answer: (body: OwnerSendBody) => Promise<unknown> = async () => ({fate: "accepted", conversation_id: "c"})) {
  const ledger = new SentMessageLedger(key, null);
  const sent: OwnerSendBody[] = [];
  ledger.useTransport(async body => { sent.push(body); return await answer(body) as never; });
  return {ledger, sent, ids: () => sent.map(body => body.sender_message_id)};
}

// These protect a browser-only boundary: a send the person asked for has not reached the
// server yet. The ledger holds it in order until its files are ready.
describe("video attachment send intent", () => {
  it("captures content/options once, preserves order, and dispatches only requested messages after validation", async () => {
    tabStorage();
    const attachment = video();
    const {ledger, sent, ids} = ledgerSending("order");
    const other = { ...video(), id: 2, fileKey: "other" };
    const first = entry(attachment); const second = entry(other, "second", 2);
    await ledger.add(first); await ledger.add(second);
    expect(queuedMessageLabel(ledger.find(first.messageId)!.content)).toBe("captured words, recording.mp4");
    attachment.uploadId = "ready-token"; attachment.phase = "validating";
    await ledger.pump(); expect(ids()).toEqual([]);
    // Later edits are another draft and cannot change the queued snapshot.
    const laterDraft = {...draft(), text: "later words", runSelection: {backendKey: "codex", model: "another-model", reasoningEffort: null}};
    expect(laterDraft.text).not.toBe(first.composerAttempt!.draftBeforeSend.text);
    // The second upload finishes while the first post still waits for the line.
    attachment.phase = "ready";
    ledger.touch();
    other.uploadId = "second-token"; other.phase = "ready";
    ledger.touch();
    await vi.waitFor(() => expect(ledger.messages.map(message => message.fate.kind)).toEqual(["accepted", "accepted"]));
    expect(ids()).toEqual(["first", "second"]);
    expect(sent[1]?.content.at(-1)).toEqual({piece: "attachment_upload", upload_id: "second-token"});
    expect(sent[0]?.content).toEqual([{piece: "text", text: "captured words"}, {piece: "attachment_upload", upload_id: "ready-token"}]);
    const content = [{piece: "text" as const, text: "captured words"}, {piece: "file" as const, file_name: file.name,
      stored_file_id: "copy", media_type: file.type, byte_count: file.size}];
    await ledger.apply({kind: "view", conversationId: "c", drawn: new Set(), pending: [], shownInLenses: () => ["focus"], held: [{
      held_prompt_id: "held", sender_message_id: first.messageId, sender_label: "owner", content,
      sent_at_unix_milliseconds: 1, queue_reason: "requested"
    }]});
    expect(recordedContent(ledger.find(first.messageId)!)).toEqual(content);
  });

  it("upload completion before Send never submits; after Send the ledger tries a dropped upload again by itself", async () => {
    tabStorage();
    const transfer = deferred<AttachmentUploadStatus>();
    let attempts = 0;
    const adapter: AttachmentUploadAdapter = {
      reserve: vi.fn(async () => status(`upload-${++attempts}`)),
      transfer: vi.fn(async (_id, _file, _signal, progress) => {progress(100); if (attempts === 1) return transfer.promise; return {...status("upload-2"), notice: "ffmpeg is missing"};}),
      status: vi.fn(async () => status()), copy: vi.fn(), cancel: vi.fn(async () => undefined)
    };
    const ledger = new SentMessageLedger("retry", null, adapter);
    const sent: string[] = [];
    ledger.useTransport(async body => { sent.push(body.sender_message_id!); return {fate: "accepted", conversation_id: "c"} as never; });
    const uploads = new AttachmentTransfers(adapter, () => ledger.touch());
    const attachment = uploads.create(file, 1, destination);
    const firstUpload = uploads.start(attachment);
    await Promise.resolve(); expect(attachment.phase).toBe("validating");
    transfer.reject(new Error("connection failed")); await firstUpload;
    // A draft's failed file has no send intent.
    expect(attachment.phase).toBe("failed"); expect(sent).toEqual([]);
    vi.useFakeTimers();
    try {
      await ledger.add(entry(attachment));
      expect(ledger.find("first")?.fate.kind).toBe("waiting");
      await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_WAITS_MILLISECONDS[0]);
      await vi.waitFor(() => expect(sent).toEqual(["first"]));
      // The whole file went again under a new reservation, and the dropped one was let go.
      expect(adapter.transfer).toHaveBeenCalledTimes(2);
      expect(attachment.notice).toBe("ffmpeg is missing");
      expect(adapter.cancel).toHaveBeenCalledWith("upload-1");
    } finally { vi.useRealTimers(); }
  });

  it("leaving the page keeps the draft and sent transfers running", async () => {
    tabStorage();
    const sentFile = deferred<AttachmentUploadStatus>();
    const draftFile = deferred<AttachmentUploadStatus>();
    const signals = new Map<string, AbortSignal>();
    const adapter: AttachmentUploadAdapter = {
      reserve: vi.fn(async (_destination, selected) => status(selected.name)),
      transfer: vi.fn(async (id, _file, signal) => { signals.set(id, signal); return id === "sent.mp4" ? sentFile.promise : draftFile.promise; }),
      status: vi.fn(async () => status()), copy: vi.fn(), cancel: vi.fn(async () => undefined)
    };
    const {ledger, ids} = ledgerSending("handover");
    const page = new AttachmentTransfers(adapter, () => undefined);
    const sentAttachment = page.create(new File(["sent"], "sent.mp4", {type: "video/mp4"}), 1, destination);
    const draftAttachment = page.create(new File(["draft"], "draft.mp4", {type: "video/mp4"}), 2, destination);
    void page.start(sentAttachment); void page.start(draftAttachment);
    await vi.waitFor(() => expect(signals.size).toBe(2));
    await ledger.add(entry(sentAttachment));
    page.dispose();
    expect(signals.get("draft.mp4")?.aborted).toBe(false);
    draftFile.resolve(status("draft.mp4"));
    await vi.waitFor(() => expect(draftAttachment.phase).toBe("ready"));
    expect(ids()).toEqual([]);
    expect(signals.get("sent.mp4")?.aborted).toBe(false);
    sentFile.resolve(status("sent.mp4"));
    await vi.waitFor(() => expect(ids()).toEqual(["first"]));
  });

  it("cancel removes the requested send and cannot overwrite a newer draft", async () => {
    tabStorage();
    const attachment = video(); const pending = entry(attachment);
    const {ledger, ids} = ledgerSending("cancel");
    await ledger.add({...pending, fate: {kind: "waiting", paused: "Kept"}});
    const attempt = pending.composerAttempt!;
    const newer = {...attempt.draftAfterSend, text: "new words", compositionRevision: 4};
    const result = restoreRefusedComposerSend(newer, attempt, 0);
    expect(result.restored).toBe(false); expect(result.draft.text).toBe("new words");
    await ledger.apply({kind: "remove", messageId: pending.messageId});
    attachment.uploadId = "ready-token"; attachment.phase = "ready";
    await ledger.pump(); expect(ids()).toEqual([]);
    const restoration = restoreRefusedComposerSend(attempt.draftAfterSend, attempt, 0);
    expect(restoration.restored).toBe(true); expect(restoration.draft.text).toBe("captured words");
    expect(restoration.draft.pendingUploads?.[0]?.uploadId).toBe("ready-token");
  });

  it("a message that waits for the person steps aside, so later sends go", async () => {
    tabStorage();
    const {ledger, ids} = ledgerSending("blocked");
    await ledger.add({...entry(video()), fate: {kind: "waiting", paused: "Kept"}});
    await ledger.add(entry(undefined, "later", 2));
    await vi.waitFor(() => expect(ids()).toEqual(["later"]));
    expect(ledger.find("first")?.fate).toEqual({kind: "waiting", paused: "Kept"});
  });

  it("an ambiguous dispatch failure retains its original identity and holds the line until it is known", async () => {
    tabStorage();
    // Home is out of reach for the first two questions. Then it says it holds the message.
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      asked.push(input);
      if (asked.length < 3) throw new Error("offline");
      return Response.json({outcome: {message_id: "first", conversation_id: "c", outcome: "pending", refusal_reason: null, refusal_code: null, reason: null, conversation_removed: false}});
    }));
    vi.useFakeTimers();
    try {
      // A ledger with an owner can ask home, so the send with no answer holds the line until then.
      const ledger = new SentMessageLedger("ambiguous", {kind: "chief", id: "chief"});
      const sent: string[] = [];
      ledger.useTransport(async body => { sent.push(body.sender_message_id!); if (body.sender_message_id === "first") throw new Error("connection lost"); return {fate: "accepted", conversation_id: "c"} as never; });
      await ledger.add(entry(undefined));
      await vi.waitFor(() => expect(ledger.find("first")?.fate.kind).toBe("no_answer"));
      await ledger.add(entry(undefined, "later", 2));
      await vi.advanceTimersByTimeAsync(ASK_FIRST_WAIT_MILLISECONDS);
      expect(asked).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2 * ASK_FIRST_WAIT_MILLISECONDS);
      expect(asked).toHaveLength(2);
      expect(sent).toEqual(["first"]);
      // The third question gets the answer: the line moves on, and nothing is asked or sent again.
      await vi.advanceTimersByTimeAsync(4 * ASK_FIRST_WAIT_MILLISECONDS);
      await vi.waitFor(() => expect(sent).toEqual(["first", "later"]));
      await vi.advanceTimersByTimeAsync(10 * ASK_LONGEST_WAIT_MILLISECONDS);
      expect(asked).toHaveLength(3);
      expect(asked.every(path => path.startsWith("/api/conversation/owner-sends/first?"))).toBe(true);
      expect(sent).toEqual(["first", "later"]);
      // A ledger with no owner cannot ask, so such a send never holds its line.
      const {ledger: ownerless, ids} = ledgerSending("ownerless", async body => { if (body.sender_message_id === "first") throw new Error("connection lost"); return {fate: "accepted", conversation_id: "c"}; });
      await ownerless.add(entry(undefined));
      await vi.waitFor(() => expect(ownerless.find("first")?.fate.kind).toBe("no_answer"));
      await ownerless.add(entry(undefined, "later", 2));
      await vi.waitFor(() => expect(ids()).toEqual(["first", "later"]));
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it("reload retains its transcript time, text, and ready metadata, and the message goes on by itself", async () => {
    const store = tabStorage();
    const attachment = video(); attachment.phase = "ready"; attachment.uploadId = "saved-token";
    await saveSentMessages("owner", [entry(attachment, "first", 1772000000000)]);
    expect([...store.values()].join("")).not.toContain("privateBytes");
    expect([...store.values()].join("")).not.toContain("never persist these");
    const [recalled] = await recallSentMessages("owner");
    expect(recalled?.sentAtUnixMilliseconds).toBe(1772000000000);
    expect(recalled?.composerAttempt?.draftBeforeSend.text).toBe("captured words");
    expect(recalled?.composerAttempt?.draftBeforeSend.pendingUploads?.[0]?.uploadId).toBe("saved-token");
    expect(recalled?.fate).toEqual({kind: "waiting"});
    const {ledger, ids} = ledgerSending("owner");
    await ledger.load();
    await vi.waitFor(() => expect(ids()).toEqual(["first"]));
  });
});
// Generic tokens must survive the same ready-reference reload boundary as video did.
it("accepts arbitrary and empty files under one cap, and restores ready refs without file bytes", async () => {
  const transfers = new AttachmentTransfers({ reserve: vi.fn(), transfer: vi.fn(), status: vi.fn(async () => ({ ...status("binary-token"), filename: "archive.bin", notice: "ffmpeg is missing", byte_count: 24 * 1024 * 1024, received_bytes: 24 * 1024 * 1024, media_type: "application/octet-stream" })), copy: vi.fn(), cancel: vi.fn() }, () => {});
  const empty = transfers.create({ name: "empty.unknown", size: 0, type: "" } as File, 1, destination);
  expect(empty.byteCount).toBe(0);
  const selected = transfers.create({ name: "archive.bin", size: 24 * 1024 * 1024, type: "application/octet-stream" } as File, 2, destination);
  selected.phase = "ready"; selected.uploadId = "binary-token";
  expect(() => transfers.create({ name: "too-large.bin", size: 250 * 1024 * 1024 + 1 } as File, 3, destination)).toThrow("Choose a file up to 262 MB.");
  const pieces = pendingUploadsAsPieces([selected]);
  expect(pieces).toEqual([{ piece: "attachment_upload", upload_id: "binary-token" }]);
  const [restored] = restoredPendingUploads(pieces, destination);
  expect(restored.phase).toBe("validating"); expect(restored.file).toBeUndefined();
  await transfers.validate(restored);
  expect(restored.notice).toBe("ffmpeg is missing"); expect(restored.fileName).toBe("archive.bin"); expect(restored.byteCount).toBe(24 * 1024 * 1024);
  expect(pendingUploadsAsPieces([restored])).toEqual(pieces);
});

// An artifact mounts a second composer over the same draft while a transfer can still run.
// Reuse the current adapter fixture to prove it keeps one owner and releases accepted refs.
it("keeps a pending streamed file across composer remounts and clears its ready reference", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key)}});
  const transfer = deferred<AttachmentUploadStatus>();
  const adapter = { reserve: vi.fn(async () => status("shared-file")), transfer: vi.fn(async () => transfer.promise), status: vi.fn(async () => status("shared-file")), copy: vi.fn(), cancel: vi.fn(async () => {}) };
  const firstOwner = attachmentTransfersFor("artifact-draft", adapter);
  const pending = firstOwner.create(file, 1, destination);
  const ready = { ...pending, id: 0, uploadId: "older-ready", phase: "ready" as const, file: undefined };
  openAttachmentDraft("artifact-draft", [ready, pending]);
  const completing = firstOwner.start(pending);
  const { resumeDraftUploads } = await import("../src/lib/conversation/attachmentUploads/messageDraft");
  // Edit in Review can return a transfer before its PUT finishes.
  resumeDraftUploads("artifact-draft", [pending]);
  const secondOwner = attachmentTransfersFor("artifact-draft", adapter);
  expect(secondOwner).toBe(firstOwner);
  const reopened = openAttachmentDraft("artifact-draft", [{ ...ready }]);
  expect(reopened).toEqual([ready, pending]);
  expect(reopened[1]).toBe(pending);
  await Promise.resolve();
  transfer.resolve(status("shared-file"));
  await completing;
  expect(adapter.transfer).toHaveBeenCalledOnce();
  expect(pending.file).toBeUndefined();
  expect(pendingUploadsAsPieces(liveAttachmentDrafts.get("artifact-draft")!)).toEqual([{piece:"attachment_upload",upload_id:"older-ready"},{piece:"attachment_upload",upload_id:"shared-file"}]);
  clearAttachmentDraft("artifact-draft");
  expect(liveAttachmentDrafts.get("artifact-draft")).toEqual([]);
  expect(openAttachmentDraft("artifact-draft", [{ ...ready }])).toEqual([]);
  expect([...store.values()].join("")).not.toContain("shared-file");

  // A saved question can lack the file from Edit or hold the only copy after a Ticket switch.
  tabStorage();
  const { importMessageFiles } = await import("../src/lib/conversation/attachmentUploads/messageDraft");
  const { rememberDraftUploads, recallDraftUploads } = await import("../src/lib/conversation/attachmentUploads/localSends");
  const key = "owner:ticket:t_video";
  const old = key + ":follow-up:question";
  const saved = (name: string) => ({...ready, fileKey: name, uploadId: name, fileName: name});
  rememberDraftUploads(key, [saved("edit"), saved("expired")]);
  rememberDraftUploads(old, [saved("draft"), saved("sent")]);
  rememberDraftUploads("review-draft:c", [saved("draft"), saved("review")]);
  await importMessageFiles(key, destination, "c");
  const check = new AttachmentTransfers({...adapter, status: async id => ({
    ...status(id), state: id === "sent" ? "linked" : id === "expired" ? "cancelled" : "ready"
  })}, () => {});
  await Promise.all(openAttachmentDraft(key).map(file => check.validate(file)));
  expect(recallDraftUploads(key).map(file => file.uploadId)).toEqual(["edit", "expired", "draft", "review"]);
  expect(openAttachmentDraft(key).find(file => file.uploadId === "expired")).toMatchObject({
    phase: "failed", error: "This file is no longer ready. Select it again."
  });
  expect(recallDraftUploads(old)).toEqual([]);
  expect(recallDraftUploads("review-draft:c")).toEqual([]);
});

// Upload progress reaches 100% before the PUT returns its terminal status. The component
// observes validating then, but only the live transfer can decide its ready/failed outcome.
it("does not race a live validating PUT with a status GET, and deduplicates resumed validation", async () => {
  const uploading = deferred<AttachmentUploadStatus>();
  const resumed = deferred<AttachmentUploadStatus>();
  const adapter = { reserve: vi.fn(async () => status("live-file")),
    transfer: vi.fn(async (_id: string, selected: File, _signal: AbortSignal, progress: (bytes: number) => void) => {progress(selected.size); return uploading.promise;}),
    status: vi.fn(async () => resumed.promise), copy: vi.fn(), cancel: vi.fn(async () => {}) };
  const transfers = new AttachmentTransfers(adapter, () => {});
  const pending = transfers.create(file, 1, destination);
  const completing = transfers.start(pending);
  await Promise.resolve();
  expect(pending.phase).toBe("validating");
  await transfers.validate(pending);
  expect(adapter.status).not.toHaveBeenCalled();
  uploading.resolve(status("live-file"));
  await completing;
  expect(pending.phase).toBe("ready");
  const restored = {...pending, phase:"validating" as const};
  const first = transfers.validate(restored);
  const second = transfers.validate(restored);
  expect(adapter.status).toHaveBeenCalledOnce();
  resumed.resolve(status("live-file"));
  await Promise.all([first, second]);
  expect(restored.phase).toBe("ready");
});

// Existing reload cases serialize token metadata only. This case proves that the actual
// local File and an explicitly refused reservation return to the upload owner together.
it("restores File bytes and photos after screen replacement and resumes only proven refused reservations", async () => {
  const { flushFiles, restoreFiles } = await import("../src/lib/outbox/files");
  const { recallDraftUploads, rememberDraftUploads } = await import("../src/lib/conversation/attachmentUploads/localSends");
  tabStorage();
  const adapter: AttachmentUploadAdapter = {
    reserve: vi.fn(async () => status("restored-reservation")),
    transfer: vi.fn(async (_id, bytes) => {expect(await bytes.text()).toBe("preserved-file-bytes"); return status("restored-reservation");}),
    status: vi.fn(async () => status()), copy: vi.fn(), cancel: vi.fn(async () => undefined)
  };
  const original = new AttachmentTransfers(adapter, () => undefined);
  const attachment = original.create(new File(["preserved-file-bytes"], "update.txt"), 8123, destination);
  const reserved = original.create(new File(["preserved-file-bytes"], "reserved.txt"), 8124, destination);
  reserved.uploadId = "reserved-before-update";
  rememberDraftUploads("update-test", [attachment, reserved]);
  await flushFiles();
  original.dispose();
  // Earlier versions left bytes with no draft. Keep a waiting send with the same name.
  const { put, read, nameOf } = await import("../src/lib/outbox/storage");
  vi.stubGlobal("location", { protocol: "panels:" });
  Object.assign(window, { localStorage: { length: 0 } });
  const queued = { ...attachment, fileKey: "queued" };
  await put(nameOf("file", "orphan"), { attachment: { ...attachment, fileKey: "orphan" } });
  await put(nameOf("file", "queued"), { attachment: queued });
  await saveSentMessages("owner:ticket:queued", [entry(queued)]);
  await restoreFiles([]);
  await vi.waitFor(async () => expect(await read(nameOf("file", "orphan"))).toBeUndefined());
  expect(await read(nameOf("file", "queued"))).toBeDefined();

  const attachments = recallDraftUploads("update-test");
  expect(await attachments[0]!.file!.text()).toBe("preserved-file-bytes");
  const owner = new AttachmentTransfers(adapter, () => undefined);
  owner.restore(attachments);
  expect(adapter.reserve).not.toHaveBeenCalled();
  await restoreFiles([{id:"refused", input:"/api/conversation/video-uploads", method:"POST", body:JSON.stringify({destination, filename:"update.txt", byte_count:20})}]);
  await vi.waitFor(() => expect(attachments[0]!.phase).toBe("ready"));
  expect(adapter.reserve).toHaveBeenCalledOnce();
  expect(adapter.transfer).toHaveBeenCalledOnce();
  expect(attachments[1]!.phase).toBe("interrupted");
  // A ready upload still needs its bytes until the answer goes through.
  const { finishUserInputDraft } = await import("../src/lib/conversation/userInput");
  const answerKey = nameOf("file", attachment.fileKey!);
  expect(await read(answerKey)).toBeDefined();
  finishUserInputDraft("c", { requestId: "r", questions: [] },
    { q: { answers: [], attachments: pendingUploadsAsPieces([attachments[0]!]) } }, "owner:chief");
  await flushFiles();
  expect(await read(answerKey)).toBeUndefined();
  expect(await read(nameOf("file", reserved.fileKey!))).toBeDefined();
  await restoreFiles([{id:"refused-put", input:"/api/conversation/attachment-uploads/reserved-before-update/bytes", method:"PUT", body:null}]);
  await vi.waitFor(() => expect(attachments[1]!.phase).toBe("ready"));
  expect(adapter.reserve).toHaveBeenCalledOnce();
  expect(adapter.transfer).toHaveBeenLastCalledWith("reserved-before-update", expect.any(File), expect.any(AbortSignal), expect.any(Function));
  owner.dispose();
  vi.unstubAllGlobals();

  // Message and note boxes show their photos again, also when the browser refuses to store a File.
  vi.resetModules();
  tabStorage();
  const allow = refuseFiles();
  try {
    const adapter: AttachmentUploadAdapter = { reserve: vi.fn(), transfer: vi.fn(), status: vi.fn(), copy: vi.fn(), cancel: vi.fn() };
    const boxes = ["owner:chief", "proposal:t_video:note"];
    const before = await import("../src/lib/conversation/attachmentUploads/uploads");
    const transfers = new before.AttachmentTransfers(adapter, () => undefined);
    for (const [index, box] of boxes.entries())
      before.publishAttachmentDraft(box, [transfers.create(new File([`photo ${index}`], "photo.jpg", { type: "image/jpeg" }), 1, destination),
        // Edit makes a server copy of a sent photo. It has no file in this browser.
        { id: 2, fileKey: `copy ${index}`, fileName: "sent.jpg", byteCount: 5, mediaType: "image/jpeg", destination,
          uploadId: `copy-${index}`, phase: "ready", receivedBytes: 5, previewUrl: "/sent/photo" }]);
    await (await import("../src/lib/outbox/files")).flushFiles();
    await (await import("../src/lib/outbox/drafts")).flushDrafts();
    transfers.dispose();
    window.dispatchEvent(new Event("pagehide"));

    vi.resetModules();
    const files = await import("../src/lib/outbox/files");
    const { openDraft } = await import("../src/lib/outbox/drafts");
    const { openAttachmentDraft } = await import("../src/lib/conversation/attachmentUploads/uploads");
    // A note box opens before the saved files are read.
    openAttachmentDraft(boxes[1]!);
    await files.restoreFiles([]);
    await openDraft(boxes[0]!);
    for (const [index, box] of boxes.entries()) {
      const [photo, copy] = openAttachmentDraft(box);
      expect(copy!.previewUrl).toBe("/sent/photo");
      expect(await (await fetch(photo!.previewUrl!)).text()).toBe(`photo ${index}`);
      expect(photo!.file).toMatchObject({ name: "photo.jpg", type: "image/jpeg" });
      const inAnotherTab = { ...photo!, file: undefined };
      await files.recoverUpload(inAnotherTab);
      expect(inAnotherTab.file).toBeInstanceOf(File);
    }
  } finally { allow(); }
});

// An update replaces the page, so a file whose only bytes are here must be saved first. A saved
// file, a finished upload or a removed file has nothing left to lose.
it("holds an update only while a file still needs a save that fails", async () => {
  vi.resetModules();
  const { AttachmentTransfers } = await import("../src/lib/conversation/attachmentUploads/uploads");
  const { flushFiles } = await import("../src/lib/outbox/files");
  tabStorage();
  const transfers = new AttachmentTransfers({ reserve: vi.fn(async () => status()), transfer: vi.fn(async () => status()),
    status: vi.fn(), copy: vi.fn(), cancel: vi.fn(async () => undefined) }, () => undefined);
  let allow = refuseDatabase();
  transfers.create(new File(["one"], "saved.txt"), 1, destination);
  await expect(flushFiles()).rejects.toThrow("refused");
  allow();
  await expect(flushFiles()).resolves.toBeUndefined();
  closeDatabases();
  allow = refuseDatabase();
  await expect(flushFiles()).resolves.toBeUndefined();
  const uploaded = transfers.create(new File(["two"], "uploaded.txt"), 2, destination);
  const removed = transfers.create(new File(["three"], "removed.txt"), 3, destination);
  await transfers.start(uploaded);
  expect(uploaded.phase).toBe("ready");
  await expect(flushFiles()).rejects.toThrow("refused");
  transfers.remove(removed);
  await expect(flushFiles()).resolves.toBeUndefined();
  allow();
  // Full storage would refuse the bytes too, so a large file is not read into memory.
  allow = refuseFiles("QuotaExceededError");
  const large = new File(["four"], "large.mp4", { type: "video/mp4" });
  const read = vi.spyOn(large, "arrayBuffer");
  transfers.create(large, 4, destination);
  await expect(flushFiles()).rejects.toThrow("File refused");
  expect(read).not.toHaveBeenCalled();
  allow();
});

// A reload stops every transfer. A sent file whose bytes this tab kept starts again from them;
// one whose bytes are gone steps out of the line, and the messages behind it go.
it("starts a sent file again after a reload from its kept bytes, and lets a message whose bytes are gone step out", async () => {
  tabStorage();
  const adapter: AttachmentUploadAdapter = {
    reserve: vi.fn(async () => status("after-reload")), transfer: vi.fn(async () => status("after-reload")),
    status: vi.fn(async () => status()), copy: vi.fn(), cancel: vi.fn(async () => undefined)
  };
  const ledger = new SentMessageLedger("reloaded", null, adapter);
  const sent: OwnerSendBody[] = [];
  ledger.useTransport(async body => { sent.push(body); return {fate: "accepted", conversation_id: "c"} as never; });
  const kept = {...video(), phase: "interrupted" as const, uploadId: "before-reload"};
  const gone = {...video(), id: 2, phase: "interrupted" as const, file: undefined};
  await ledger.apply({kind: "recalled", messages: [
    {...entry(kept, "kept", 1), restored: true}, {...entry(gone, "gone", 2), restored: true}, {...entry(undefined, "later", 3), restored: true}]});
  await vi.waitFor(() => expect(sent.map(body => body.sender_message_id)).toEqual(["kept", "later"]));
  expect(sent[0]?.content).toContainEqual({piece: "attachment_upload", upload_id: "after-reload"});
  expect(adapter.cancel).toHaveBeenCalledWith("before-reload");
  expect(ledger.find("gone")?.fate).toMatchObject({kind: "refused", local: true, reason: expect.stringContaining("attach it again")});
});

// A send in flight when the page went away is asked about, never failed blindly. It holds the
// line until home answers for it: here, or not at all, and then the next message goes.
it("holds the line behind a restored send until home answers for it, then advances later unsent intent", async () => {
  tabStorage();
  await saveSentMessages("late-receipt", [{...entry(undefined, "arrived", 1), fate: {kind: "sending"}},
    {...entry(undefined, "lost", 2), fate: {kind: "sending"}}, entry(undefined, "later", 3)]);
  const {ledger, ids} = ledgerSending("late-receipt");
  await ledger.load(); await ledger.pump();
  await vi.waitFor(() => expect(ledger.find("lost")?.fate.kind).toBe("checking"));
  expect(ids()).toEqual([]);
  await ledger.apply({kind: "owner_send", messageId: "arrived", outcome: {message_id: "arrived", conversation_id: "c", outcome: "delivered", refusal_reason: null, refusal_code: null, reason: null, conversation_removed: false}});
  await ledger.pump();
  expect(ids()).toEqual([]);
  // Home has no record of the other: it never arrived, steps out with its own actions, and the line goes on.
  await ledger.apply({kind: "owner_send", messageId: "lost", outcome: null});
  await vi.waitFor(() => expect(ids()).toEqual(["later"]));
  expect(ledger.find("lost")?.fate).toEqual({kind: "no_answer", neverArrived: true});
});
