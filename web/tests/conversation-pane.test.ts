import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import PaneWithQueryClient from "./fixtures/PaneWithQueryClient.svelte";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";
import type { ConversationViewItem, CredentialRequestRowBody } from "../src/lib/conversation/view/contracts";
import type { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";

const base = { conversationId: "c-1", draftKey: "conversation-pane", onSend: async () => "accepted" as const };
const ask = { askId: "a-1", title: "Upload build 41", detail: null, options: [{ option_id: "allow", label: "Allow once", option_kind: "allow_once" as const }] };
const userInput = { requestId: "q-1", questions: [
  { question_id: "a", header: "Style", question: "Which style?", multi_select: false, allow_other: true, options: [{ label: "Soft", description: "" }] }
] };
const keyRequest: CredentialRequestRowBody = {
  kind: "credential_request", request_id: "r-1", name: "SENTRY_AUTH_TOKEN", provider: "Sentry",
  use: "Upload dSYMs from CI.", auth_kind: "bearer", header_name: null, fields: null, help: null, help_url: null,
  replacement: null, state: "pending", credential: null, delivery: null
};

function held(key: string, text: string): SentMessage {
  return {
    messageId: key, restored: true, fromServer: true, conversationId: "c-1", content: [{ piece: "text", text }],
    senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: 1,
    fate: { kind: "held", heldPromptId: `hp-${key}`, position: 1, count: 1, queueReason: null }
  };
}


describe("a waiting ask in the docked conversation", () => {
  it("is the composer at rest, and the dock line gives it the preview's room", () => {
    for (const [props, label] of [
      [{ ask }, "Needs your permission"],
      [{ userInput }, "Needs your answer"]
    ] as const) {
      const body = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest", ...props } }).body;
      expect(body).toContain(label);
      expect(body).toContain("data-conversation-rest-ask-below");
    }
    const quiet = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest" } }).body;
    expect(quiet).toContain("data-conversation-rest-bar");
    expect(quiet).not.toContain("data-conversation-rest-ask-below");
  });
});

// Risk: a pending key request taking over the composer again.
describe("a pending key request", () => {
  it("stays in Chat as its card, and the composer keeps its text box", () => {
    const row = (key: string, sequence: number, value: CredentialRequestRowBody): ConversationViewItem => ({
      kind: "row", key, row_kind: "credential_request", sender_message_id: null, source_sequence: sequence,
      order: { sequence, slot: 0 }, changed_through_sequence: sequence, created_at: sequence, turn_key: null, work_group_key: null,
      fold_rule: "never", body: { kind: "inline", value }
    });
    const items = [
      row("e1", 1, keyRequest),
      row("e2", 2, { ...keyRequest, request_id: "r-2", provider: "PostHog" })
    ];
    const reader = {
      id: "c-1", lens: "focus", coverage: 2, entryPhase: "ready", restorationAnchor: null, restorationAttempt: 0,
      pages: [{ conversation_id: "c-1", protocol_version: 1, projection_version: 1, lens: "focus", scope: { kind: "timeline", key: null }, items, older: null, newer: null, body_bytes: 0 }],
      status: null, discardedBodies: 0,
      isExpanded: () => false, expand: async () => {}, load: async () => {}, textBodyReady: () => {}, failTextRestoration: () => {}, body: async () => "", receipts: async () => ({ receipts: [] })
    } as unknown as ConversationViewReader;
    const body = render(PaneWithQueryClient, { props: { ...base, conversationState: "opened", reader } }).body;
    expect(body.match(/data-credential-request="r-[12]"/g)).toEqual(['data-credential-request="r-1"', 'data-credential-request="r-2"']);
    const box = body.indexOf("data-conversation-box");
    expect(box).toBeGreaterThan(-1);
    expect(body.slice(box)).not.toContain("data-credential-request");
    expect(body).toContain("data-conversation-input");
    expect(body).not.toContain("data-conversation-ask-open");
  });
});

// Risk: the open Focus conversation says "Working" twice, or Full loses its only clock.
describe("the dock's working line", () => {
  it("leaves only the open Focus conversation", () => {
    const line = (conversationState: "rest" | "opened", lens: "focus" | "full") =>
      render(PaneWithQueryClient, { props: { ...base, conversationState, lens, running: true } }).body.includes("data-conversation-rest-line");
    expect(line("rest", "focus")).toBe(true);
    expect(line("opened", "focus")).toBe(false);
    expect(line("opened", "full")).toBe(true);
  });
});

describe("the header", () => {
  it("says the dock's state while the Worker is set up: no setup step, Machine offline when the Mac is away", () => {
    const workerSetup = { step: "preparing_workspace" as const, began_at: 1, machine_id: "mac" };
    const setting = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest", workerSetup } }).body.replace(/<!--[^]*?-->/g, "");
    expect(setting).toMatch(/<div class="cv-system-line[^>]*data-conversation-rest-line[^>]*><div[^>]*><span[^>]*data-conversation-system-mark="spinner"[^]*?<span class="cv-system-line-words[^>]*>Setting up</);
    expect(setting).not.toContain("preparing workspace");
    for (const conversationState of ["opened", "rest"] as const) {
      const body = render(PaneWithQueryClient, { props: { ...base, conversationState, workerSetup, activityUncertain: true } }).body.replace(/<!--[^]*?-->/g, "");
      expect(body).toContain(">Machine offline</span>");
      expect(body).not.toContain("Setting up");
      expect(body).not.toContain('data-conversation-system-mark="spinner"');
    }
  });
});

it("draws a first message and its refusal before any conversation exists", () => {
  const first = { ...held("first", "Start here"), fromServer: false, conversationId: null };
  const draw = (fate: SentMessage["fate"]) => render(PaneWithQueryClient, { props: {
    ...base, conversationId: "", conversationState: "opened", ownSenderLabel: "owner", outgoingMessages: [{ ...first, fate }], onSendHeldPromptAgain: async () => {}
  } }).body;
  expect(draw({ kind: "sending" })).toContain('data-conversation-outgoing="first"');
  const refused = draw({ kind: "refused", reason: "Not delivered. The machine is away.", detail: "" });
  expect(refused).toContain('data-undelivered="" data-conversation-outgoing="first"');
  expect(refused).toContain('data-conversation-held-send-again="first"');
});

describe("queued messages in the pane", () => {
  it("wait in the tray on the composer's top edge, one line each, not in the thread", () => {
    const { body } = render(PaneWithQueryClient, {
      props: { ...base, conversationState: "opened", running: true, supportsSteer: true, outgoingMessages: [held("a", "After that, log each 429")] }
    });
    const content = body.indexOf("data-conversation-content");
    const stack = body.indexOf("data-conversation-held-stack");
    expect(content).toBeGreaterThan(-1);
    expect(stack).toBeGreaterThan(body.indexOf("data-conversation-composer"));
    expect(stack).toBeLessThan(body.indexOf("data-conversation-held-row"));
    expect(stack).toBeLessThan(body.indexOf("data-conversation-box"));
    const tray = body.slice(stack, body.indexOf("data-conversation-box"));
    expect(tray).toContain("After that, log each 429");
    expect(tray).not.toContain("c2-bubble");
    expect(tray).not.toContain("Queued ·");
    expect(tray).not.toContain("data-conversation-held-more");
  });

  it("names files beside captions and on file-only rows, with Edit for each held message", () => {
    const photo = { piece: "image" as const, stored_file_id: "east", file_name: "East.png", media_type: "image/png" };
    const outgoingMessages = [
      { ...held("a", "Trail"), content: [{ piece: "text" as const, text: "Trail" }, photo] },
      { ...held("b", ""), content: [{ ...photo, stored_file_id: "west", file_name: "West.png" }] }
    ];
    const { body } = render(PaneWithQueryClient, {
      props: { ...base, conversationState: "opened", running: true, outgoingMessages, onDiscardHeldPrompt: async () => true }
    });
    expect(body).toContain("Trail · East.png");
    expect(body).toContain("West.png");
    expect(body).not.toContain("0 images");
    expect(body).toContain("data-conversation-held-edit");
  });
});
