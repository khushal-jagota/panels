import { describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import UserMessage from "../src/components/conversation/UserMessage.svelte";
import { promptOutcomeStatus, refusalOffersResend, workerStepRefusal, type TranscriptRow } from "../src/lib/conversation/transcript";
import {
  RESEND_RECORDED_MESSAGE,
  editableUploadsFromRecorded,
  uploadsFromRecorded,
  type ResendRecordedMessage
} from "../src/lib/conversation/resendRefused";
import { fateOfOwnerSend, type SentMessage } from "../src/lib/conversation/sentMessages/fate";
import { sentMessageLedger, sentMessageLedgerKey } from "../src/lib/conversation/sentMessages/ledger.svelte";
import type { AttachmentUploadAdapter } from "../src/lib/conversation/attachmentUploads/contracts";
import type { DeliveredMessage, MessagePiece, OwnerSendBody } from "../src/lib/conversation/wire";
import { rowForBody } from "../src/lib/conversation/view/presentation";
import type { RefusedPromptRowBody } from "../src/lib/conversation/view/contracts";
import { tabStorage } from "./support/tabStorage";
import LiveConversationWithQueryClient from "./fixtures/LiveConversationWithQueryClient.svelte";

const drawnFate = vi.hoisted(() => ({ conversationId: null as string | null, page: undefined as OwnerSendBody["answers_page"] }));
vi.mock("../src/lib/conversation/ownerSend", async (original) => ({
  ...(await original<typeof import("../src/lib/conversation/ownerSend")>()),
  readOwnerSend: vi.fn(async (_owner, message_id) => ({ message_id, conversation_id: drawnFate.conversationId, outcome: "refused",
    ...(drawnFate.page && { answers_page: drawnFate.page }), refusal_reason: "backend_did_not_start", refusal_code: null, reason: "gone", conversation_removed: drawnFate.conversationId === null }))
}));

type ServerComponent = (renderer: unknown, props: Record<string, unknown>) => void;
const drawn = vi.hoisted(() => ({ row: null as unknown, tryAgain: null as (() => void) | null, menu: [] as string[], pane: {} as Record<string, any> }));
// Server rendering has no buttons to press, so keep what Try again runs and draw the line as usual.
vi.mock("../src/components/conversation/UndeliveredLine.svelte", async (original) => {
  const line = (await original<{ default: ServerComponent }>()).default;
  return { default: ((renderer, props) => {
    drawn.tryAgain = (props.primary as { run: () => void } | null)?.run ?? null;
    drawn.menu = (props.menuActions as { label: string }[]).map(action => action.label);
    line(renderer, props);
  }) satisfies ServerComponent };
});
// The pane reads its rows in effects, which server rendering does not run. Hand it the one row.
vi.mock("../src/components/conversation/ConversationPane.svelte", async () => {
  const message = (await import("../src/components/conversation/UserMessage.svelte")).default as unknown as ServerComponent;
  return { default: ((renderer, props) => {
    drawn.pane = props;
    message(renderer, { lens: "full", row: drawn.row, conversationId: null, ownSenderLabel: "owner" });
  }) satisfies ServerComponent };
});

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
    expect(edited.failure).toEqual(new Error("The stored file is missing."));
  });

  it("is offered only for refusals that sending again can get past", () => {
    expect(refusalOffersResend("backend_did_not_start")).toBe(true);
    expect(refusalOffersResend("backend_rejected_prompt")).toBe(false);
    expect(refusalOffersResend("no_such_conversation")).toBe(false);
    expect(promptOutcomeStatus(refused, true).next).toBe("Try again, or choose another model in the composer first.");
    // The same reason with the saved session gone: neither step can work, so neither is offered.
    expect(refusalOffersResend("backend_did_not_start", true)).toBe(false);
    const missing = promptOutcomeStatus({ ...refused, savedSessionMissing: true });
    expect(missing).toMatchObject({ title: "Not delivered. The saved session is missing.", detail: refused.sentence, action: "new-conversation" });
    expect(missing.next).toMatch(/if this is the active conversation, use Edit to move a queued message.*to the composer, and save its words separately.*New conversation.*discards queued messages.*without this history/i);
  });

  it("shows Try again on the refused message, at rest, and names it in the next step", async () => {
    const resend = vi.fn(async () => true);
    const html = drawWith(refused, { available: () => true, resend });
    expect(html).toContain('data-conversation-resend-refused="e7"');
    expect(html).toContain(">Try again</button>");
    expect(html).toMatch(/Not delivered. The backend did not start/);
    expect(html).not.toContain("Try again, or choose another model in the composer first.");
  });

  it("does not show Try again in a read-only pane, nor for a message that cannot be sent again", () => {
    expect(drawWith(refused, { available: () => false, resend: async () => true })).not.toContain("data-conversation-resend-refused");
    expect(drawWith({ ...refused, reason: "backend_rejected_prompt" }, { available: () => true, resend: async () => true }))
      .not.toContain("data-conversation-resend-refused");
    expect(drawWith(refused, null)).not.toContain("data-conversation-resend-refused");
    const missing = drawWith({ ...refused, savedSessionMissing: true }, { available: () => true, resend: async () => true });
    expect(missing).not.toContain("Try again");
    expect(missing).toMatch(/Not delivered. The saved session is missing/);
    // The conversation keeps its account, so a cloud computer refuses it again.
    const cloud = 'A cloud computer cannot use the account "Work".';
    const said = `Not delivered. ${cloud} In a new conversation, choose the agent in the model menu.`;
    const sentence = `${cloud} Choose the account "Personal" (--account "Personal").`;
    expect(promptOutcomeStatus({ ...refused, sentence }).title).toBe(said);
    expect(drawWith({ ...refused, sentence }, { available: () => true, resend: async () => true })).not.toContain("Try again");
    expect(fateOfOwnerSend({ message_id: "m1", conversation_id: null, outcome: "refused", refusal_reason: "backend_did_not_start", refusal_code: null, reason: sentence, conversation_removed: false })).toMatchObject({ reason: said });
    expect(promptOutcomeStatus({ ...refused, sentence: 'The account "Work" was removed.' })).toMatchObject({ title: 'Not delivered. The account "Work" was removed.', action: "choose-model" });
    expect([workerStepRefusal("backend_did_not_start", sentence), workerStepRefusal("backend_did_not_start", "spawn claude EACCES")])
      .toEqual([cloud.slice(0, -1), "the task did not start"]);
    // The browser's own copy, before the recorded row replaces it.
    const fate = fateOfOwnerSend({ message_id: "m1", conversation_id: "c1", outcome: "refused", refusal_reason: "backend_did_not_start", refusal_code: null, reason: "gone", conversation_removed: false, saved_session_missing: true })!;
    const local: SentMessage = { messageId: "m1", restored: false, conversationId: "c1", content: withFiles, senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: 1, fate };
    const drawLocal = (message: SentMessage) => render(UserMessage, { props: { lens: "full", local: message, conversationId: "c1", ownSenderLabel: "owner", onSendAgain: () => undefined } }).body;
    expect(drawLocal(local)).not.toContain("data-conversation-held-send-again");
    expect(drawLocal({ ...local, fate: { kind: "refused", reason: "gone" } })).toContain("data-conversation-held-send-again");
    // An attachment that the agent cannot read: no Try again, and Edit still brings the message back.
    const unreadable = fateOfOwnerSend({ message_id: "m1", conversation_id: "c1", outcome: "refused", refusal_reason: "attachment_not_supported", refusal_code: null, reason: null, conversation_removed: false })!;
    expect(render(UserMessage, {
      props: { lens: "full", local: { ...local, fate: unreadable }, conversationId: "c1", ownSenderLabel: "owner", onSendAgain: () => undefined },
      context: new Map<symbol, unknown>([[RESEND_RECORDED_MESSAGE, { available: () => true, resend: async () => true, editLocal: async () => true }]])
    }).body).not.toContain("data-conversation-held-send-again");
    expect(drawn.tryAgain).toBeNull();
    expect(drawn.menu).toContain("Edit");
  });

  it.each([
    ["the saved choice", "queue", "queue"],
    ["Steer when no choice was saved", undefined, "steer"]
  ] as const)("sends again with %s", async (_name, requested_mode, expected) => {
    const body: RefusedPromptRowBody = {
      kind: "prompt_refused", content: [{ piece: "text", text: "Check the build." }], sender_label: "owner",
      sender: { kind: "owner", id: "owner" }, reason: "backend_did_not_start", refusal_detail: null,
      ...(requested_mode ? { requested_mode } : {})
    };
    tabStorage();
    drawn.row = rowForBody({ key: "e7", source_sequence: 7, created_at: 1, sender_message_id: "m1" }, body);
    const sendMessage = vi.fn(async (_body: OwnerSendBody) => ({ fate: "started" }) as unknown as DeliveredMessage);
    const page = render(LiveConversationWithQueryClient, {
      props: { persistenceKey: `resend-${expected}`, label: "Chief", sendMessage }
    }).body;
    expect(page).toContain(">Try again</button>");
    drawn.tryAgain!();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]![0]).toMatchObject({ mode: expected, reconciles_sequence: 7 });

    // Home accepts the first message and refuses it later. Then the person chooses, and tries again.
    const first = { backendKey: "claude", accountId: "acc_work", model: "small", reasoningEffort: null };
    const { accountId: _, ...model } = { ...first, model: "large" };
    const sentAgain = async (id: string, choice: object | null, props: object = {}) => {
      const start = vi.fn(async (_body: OwnerSendBody) => ({ fate: "accepted", conversation_id: "c2" }) as unknown as DeliveredMessage);
      const owner = { kind: "manager" as const, id: `${id}_${expected}` };
      void render(LiveConversationWithQueryClient, { props: { persistenceKey: owner.id, label: "Manager", uploadOwner: owner, sendMessage: start, ...props } }).body;
      const ledger = sentMessageLedger(sentMessageLedgerKey(owner), owner);
      ledger.useTransport(start);
      await drawn.pane.onSend([{ piece: "text", text: "Hello." }], "steer", first);
      drawn.pane.onPreviewRunSelection(choice);
      return vi.waitFor(async () => {
        expect(ledger.messages.map(message => message.fate.kind)).toEqual(["accepted"]);
        await drawn.pane.onSendHeldPromptAgain(ledger.messages[0]!.messageId);
        expect(start).toHaveBeenCalledTimes(2);
        const { backend_key, account_id, model } = start.mock.lastCall![0];
        return [backend_key, account_id, model];
      });
    };
    expect(await sentAgain("none", null)).toEqual(["claude", "acc_work", "small"]);
    expect(await sentAgain("account", { ...model, accountId: "claude" })).toEqual(["claude", "claude", "large"]);
    // Only another model: the account of the message stays, or another one gets the bill.
    expect(await sentAgain("model", model)).toEqual(["claude", "acc_work", "large"]);
    expect(await sentAgain("agent", { ...model, backendKey: "codex" })).toEqual(["codex", undefined, "large"]);
    // A cloud computer cannot run that account.
    expect(await sentAgain("cloud", model, { startValues: { backend_key: "claude", model: "small", reasoning_effort: null, account_id: null, runs_on_first_account: true } }))
      .toEqual(["claude", undefined, "large"]);
    // The box of a conversation that exists holds the choice for its next message.
    drawnFate.conversationId = "c1";
    expect(await sentAgain("exists", { ...model, accountId: undefined }, { conversationId: "c1" })).toEqual(["claude", "acc_work", "small"]);
    drawnFate.conversationId = null;
  });

  // Risk: a retry goes out as plain text, so the page can get a second answer that disagrees.
  it("keeps the page of an answer that goes again", async () => {
    const page = { sequence: 5, place: 0, fields: [["Size", ["Small"]]] as [string, string[]][] };
    tabStorage();
    drawnFate.page = page;
    drawn.row = { ...refused, content: [{ piece: "text", text: "Size: Small" }] };
    const sendMessage = vi.fn(async (_body: OwnerSendBody) => ({ fate: "started" }) as unknown as DeliveredMessage);
    void render(LiveConversationWithQueryClient, {
      props: { persistenceKey: "resend-page", label: "Manager", uploadOwner: { kind: "manager", id: "resend-page" }, sendMessage }
    }).body;
    drawn.tryAgain!();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]![0]).toMatchObject({ reconciles_sequence: 7, answers_page: page });
    drawnFate.page = undefined;
  });
});
