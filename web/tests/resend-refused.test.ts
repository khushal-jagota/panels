import { describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import UserMessage from "../src/components/conversation/UserMessage.svelte";
import { promptOutcomeStatus, refusalOffersResend, type TranscriptRow } from "../src/lib/conversation/transcript";
import {
  RESEND_RECORDED_MESSAGE,
  editableUploadsFromRecorded,
  uploadsFromRecorded,
  type ResendRecordedMessage
} from "../src/lib/conversation/resendRefused";
import type { AttachmentUploadAdapter } from "../src/lib/conversation/attachmentUploads/contracts";
import type { MessagePiece } from "../src/lib/conversation/wire";

type PromptRow = Extract<TranscriptRow, { kind: "prompt_refused" }>;
const withFiles: MessagePiece[] = [
  { piece: "text", text: "Here is the log and the chart." },
  { piece: "file", stored_file_id: "f1", media_type: "text/plain", file_name: "ci-run.txt", byte_count: 5 },
  { piece: "image", stored_file_id: "i1", media_type: "image/png", file_name: "chart.png" },
  { piece: "file", stored_file_id: "v1", media_type: "video/mp4", file_name: "demo.mp4", byte_count: 200 * 1024 * 1024, width: 1280, height: 720 }
];
const destination = { kind: "chief" as const, id: "chief", expected_conversation_id: "c1" };
/** The server's copy step. It has every kept file but the ones named as gone. */
function copying(gone: string[] = []) {
  return {
    copy: vi.fn(async (to, stored) => {
      if (gone.includes(stored.storedFileId)) throw new Error("The stored file is missing.");
      return { upload_id: `copy-${stored.storedFileId}`, destination: to, filename: stored.fileName, byte_count: 5, received_bytes: 5,
        state: "ready", media_type: null, expires_at: 1, error: null };
    }),
    cancel: vi.fn(async () => undefined)
  } as unknown as AttachmentUploadAdapter & { copy: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
}
const refused: PromptRow = {
  key: "e7", kind: "prompt_refused", sequence: 7, createdAt: 1, content: withFiles, senderLabel: "owner",
  senderMessageId: "m1", reason: "backend_did_not_start", sentence: "the backend did not start"
};
const drawWith = (row: PromptRow, context: ResendRecordedMessage | null) => render(UserMessage, {
  props: { lens: "full", row, conversationId: "c1", ownSenderLabel: "owner" },
  context: context ? new Map<symbol, unknown>([[RESEND_RECORDED_MESSAGE, context]]) : undefined
}).body;

describe("sending again a message that was not delivered", () => {
  it("carries every kept file, a large video included, as a ready copy made by the server", async () => {
    const adapter = copying();
    const uploads = await uploadsFromRecorded("c1", withFiles, destination, adapter);
    expect(adapter.copy.mock.calls.map(([, stored]) => stored)).toEqual([
      { conversationId: "c1", storedFileId: "f1", fileName: "ci-run.txt" },
      { conversationId: "c1", storedFileId: "i1", fileName: "chart.png" },
      { conversationId: "c1", storedFileId: "v1", fileName: "demo.mp4" }
    ]);
    expect(uploads.map(({ uploadId, phase, width, height }) => ({ uploadId, phase, width, height }))).toEqual([
      { uploadId: "copy-f1", phase: "ready", width: undefined, height: undefined },
      { uploadId: "copy-i1", phase: "ready", width: undefined, height: undefined },
      { uploadId: "copy-v1", phase: "ready", width: 1280, height: 720 }
    ]);
  });

  it("sends nothing when a kept file is gone, and Edit still brings back the others", async () => {
    const adapter = copying(["i1"]);
    await expect(uploadsFromRecorded("c1", withFiles, destination, adapter)).rejects.toThrow("The stored file is missing.");
    expect(adapter.cancel).toHaveBeenCalledWith("copy-f1");
    const edited = await editableUploadsFromRecorded("c1", withFiles, destination, copying(["i1"]));
    expect(edited.uploads.map(upload => upload.uploadId)).toEqual(["copy-f1", "copy-v1"]);
    expect(edited.needsReattachment).toBe(true);
  });

  it("is offered only for refusals that sending again can get past", () => {
    expect(refusalOffersResend("backend_did_not_start")).toBe(true);
    expect(refusalOffersResend("backend_rejected_prompt")).toBe(false);
    expect(refusalOffersResend("no_such_conversation")).toBe(false);
    expect(promptOutcomeStatus(refused, true).next).toBe("Try again, or choose another model in the composer first.");
  });

  it("shows Try again on the refused message, at rest, and names it in the next step", async () => {
    const resend = vi.fn(async () => true);
    const html = drawWith(refused, { available: () => true, resend });
    expect(html).toContain('data-conversation-resend-refused="e7"');
    expect(html).toContain(">Try again</button>");
    // The line under the bubble says the cause; its actions say the rest.
    expect(html).toMatch(/Not delivered<span aria-hidden="true"> · <\/span>The backend did not start/);
    expect(html).not.toContain("Try again, or choose another model in the composer first.");
  });

  it("does not show Try again in a read-only pane, nor for a message that cannot be sent again", () => {
    expect(drawWith(refused, { available: () => false, resend: async () => true })).not.toContain("data-conversation-resend-refused");
    expect(drawWith({ ...refused, reason: "backend_rejected_prompt" }, { available: () => true, resend: async () => true }))
      .not.toContain("data-conversation-resend-refused");
    expect(drawWith(refused, null)).not.toContain("data-conversation-resend-refused");
  });
});
