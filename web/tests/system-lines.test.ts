import { afterEach, describe, expect, it, vi } from "vitest";
import { reduceSentMessages, type SentMessage } from "../src/lib/conversation/sentMessages/fate";
import { TRANSCRIPT_SEND_ACTIONS, type TranscriptSendActions } from "../src/lib/conversation/sentMessages/display";
import { render } from "svelte/server";
import UserMessage from "../src/components/conversation/UserMessage.svelte";
import TurnAnchor from "../src/components/conversation/TurnAnchor.svelte";
import ConversationDockRow from "../src/components/conversation/ConversationDockRow.svelte";
import TurnEndingItem from "../src/components/conversation/TurnEndingItem.svelte";
import { promptOutcomeStatus, turnEndingStatus, turnFailureSentence, type TranscriptRow } from "../src/lib/conversation/transcript";
import { LIMIT_RETRY, resetTime } from "../src/lib/conversation/limitRetry";
import { SvelteSet } from "svelte/reactivity";
import { openedRowsOf, placeInTranscript } from "../src/lib/conversation/openedRows";
import ProjectedTranscript from "../src/components/conversation/view/ProjectedTranscript.svelte";
import { ThreadController } from "../src/components/conversation/viewport/threadController.svelte";
import type { ConversationViewItem, ConversationViewStatus } from "../src/lib/conversation/view/contracts";
import type { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";

const read = vi.hoisted(() => ({ data: undefined as { title: string } | undefined, error: null as Error | null }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => read }));

type PromptRow = Extract<TranscriptRow, { kind: "prompt" | "prompt_refused" | "prompt_uncertain" | "prompt_discarded" }>;
const words = [{ piece: "text" as const, text: "Are you still on this?" }];
const base = { key: "e1", sequence: 1, createdAt: 1, content: words, senderLabel: "owner", senderMessageId: null };
const draw = (row: PromptRow, ownSenderLabel = "owner") => render(UserMessage, { props: { row, conversationId: "c", ownSenderLabel } }).body;
const rateLimited = "stream disconnected before completion: rate limit reached for sample-primary (resets in 41m)";

describe("what a status says", () => {
  it("names a failed turn's cause in plain words and keeps the backend's own beneath", () => {
    expect(turnEndingStatus("failed", rateLimited)).toEqual({
      tone: "error",
      title: "The turn stopped because the model's rate limit was reached.",
      detail: rateLimited,
      next: "The provider said the limit resets in 41m. Send a message after that, or choose another model.",
      action: "choose-model",
      brief: "The model's rate limit was reached. It resets in 41m."
    });
    expect(turnFailureSentence("codex app-server exited with code 1")).toBe("The turn stopped because the backend process exited.");
    expect(turnFailureSentence("The Cline account has ended. Run `cline local`.")).toBe("The turn stopped because the account has ended.");
    expect(turnFailureSentence("something nobody has seen")).toBe("The turn stopped because of an error.");
    expect(turnEndingStatus("failed", "429 Too Many Requests")?.next).toBe("Send a message once the limit resets, or choose another model.");
    // The server's sentence for a used-up allowance is shown itself, and its next step is true.
    const limit = "Codex is at its usage limit. It resets on 26 December at 14:00 UTC.";
    expect(turnEndingStatus("failed", limit)).toMatchObject({ title: limit, detail: null, action: "wait", next: expect.stringContaining("Another Codex model does not help") });
    expect(turnFailureSentence(limit)).toBe(limit);
    const named = limit.replace("Codex is", 'Codex account "Work 2" is');
    expect(turnEndingStatus("failed", named)).toMatchObject({ title: named, action: "wait", next: expect.stringContaining("Another Codex model does not help") });
    const chatgpt = "ChatGPT's usage limit is reached. See Settings > Usage in ChatGPT for the reset time and the app limit.";
    expect(turnEndingStatus("failed", chatgpt)).toMatchObject({ title: chatgpt, detail: null, action: "wait", next: expect.stringContaining("Another ChatGPT model does not help") });
    expect(turnFailureSentence(`the turn failed: ${chatgpt}`)).toBe(chatgpt);
    const forModel = "Claude is at its usage limit for this model.";
    expect(turnEndingStatus("failed", forModel)).toMatchObject({ title: forModel, action: "choose-model" });
    const spend = "You've hit your monthly spend limit · your weekly limit resets 8pm (UTC)";
    expect(turnEndingStatus("failed", spend)).toMatchObject({ title: "The turn stopped because of an error.", detail: spend });
    const actions = (sentence: string) => [
      turnEndingStatus("failed", sentence)?.action,
      promptOutcomeStatus({ kind: "prompt_refused", reason: "backend_did_not_start", sentence }).action
    ];
    for (const text of ["Codex is signed out: it has a saved login and the server rejected it.", "Antigravity is not signed in. Sign in to Antigravity from Regular Staff.", "Kimi Code is not signed in. Or sign in from Settings → Backends in Regular Staff.", "401 Unauthorized"])
      expect(actions(text)).toEqual(["sign-in", "sign-in"]);
    for (const text of ["design in progress", "invalid api key", "Tool returned 401 Unauthorized", "429 Too Many Requests"])
      expect(actions(text)).not.toContain("sign-in");
  });

  it("says an interrupted turn and a turn with no ending the same way", () => {
    expect(turnEndingStatus("interrupted", null)).toEqual({ tone: "stopped", title: "Stopped before it finished", detail: null });
    expect(turnEndingStatus("interrupted", null, 525)).toEqual({ tone: "stopped", title: "Stopped after 8m 45s", detail: null });
    expect(turnEndingStatus("completed", null)).toBeNull();
  });
});

describe("a turn's status line", () => {
  const turn = (status: ReturnType<typeof turnEndingStatus>, open = false) => {
    openedRowsOf("endings").lines.clear();
    if (open) openedRowsOf("endings").lines.add("turn/");
    const placed = ((renderer: never, props: never) => {
      placeInTranscript(() => ({ conversationId: "endings", rowKey: "turn" }));
      return TurnEndingItem(renderer, props);
    }) as unknown as typeof TurnEndingItem;
    return render(placed, { props: { status: status! } }).body;
  };
  it("a failed turn is one closed line that opens onto the backend's words and its next step", () => {
    const failed = turnEndingStatus("failed", rateLimited);
    const closed = turn(failed);
    expect(closed).toContain('data-conversation-status-tone="error"');
    expect(closed).toMatch(/This turn failed<\/span>[^]*The model's rate limit was reached\. It resets in 41m</);
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"/);
    expect(closed).not.toMatch(/data-conversation-status-(detail|choose-model)/);
    const html = turn(failed, true);
    expect(html).toContain(rateLimited);
    expect(html).toContain("data-conversation-status-choose-model");
    // A missing saved session names the one step that works, in words, and no retry or model.
    const missing = turn(turnEndingStatus("failed", "The saved session identifier is missing.", null, true), true);
    expect(missing).toContain("The saved session is missing");
    expect(missing).toMatch(/data-conversation-status-next[^>]*>If this is the active conversation, use Edit.*without this history\./);
    expect(missing).not.toMatch(/data-conversation-status-choose-model|try again/i);
    expect(turn(turnEndingStatus("failed", "401 Unauthorized"), true)).toMatch(/data-conversation-status-sign-in[^>]*>Sign in</);
  });

  it("opens only the current limit and offers a retry without repeating the message", () => {
    const status = turnEndingStatus("failed", 'Codex account "Studio" is at its usage limit.')!;
    const show = (latest: string) => render(TurnEndingItem, {
      props: { status, turn: "failed", createdAt: 1 },
      context: new Map([[LIMIT_RETRY, { latest, accounts: [], accountId: "codex" }]])
    }).body;
    const active = show("failed");
    expect(active).toContain('aria-expanded="true"');
    expect(active).toContain("Account used up");
    expect(active).toContain("Codex, Studio");
    expect(active).toContain("Codex does not say when it resets.");
    expect(active).toContain("Try again");
    expect(active).not.toContain('aria-haspopup="menu"');
    const history = show("another");
    expect(history).toContain('aria-expanded="false"');
    expect(history).not.toContain("Try again");
    expect(resetTime("It resets on 1 January at 00:01 UTC.", Date.UTC(2026, 11, 31) / 1000))
      .toBe(Date.UTC(2027, 0, 1, 0, 1));
  });

  it("keeps the backend's words closed when they are the only explanation", () => {
    expect(turn(turnEndingStatus("failed", "something nobody has seen"))).not.toContain("something nobody has seen");
  });

  // The spinner follows the server's word that the turn runs, not the rhythm of live frames:
  // a quiet tool run sends none for far longer than the 2 s it used to be allowed.
  afterEach(() => vi.useRealTimers());
  it("a running turn with no update for 30 s still turns; a turn that is no longer running draws no spinner", () => {
    vi.useFakeTimers();
    const props = { onToggle: () => {}, opened: true, lens: "full" as const, status: { kind: "working", clock: "2m 14s" } as const };
    const first = render(ConversationDockRow, { props }).body;
    vi.advanceTimersByTime(30_000);
    const quiet = render(ConversationDockRow, { props }).body;
    for (const html of [first, quiet]) {
      expect(html).toContain("is-turning");
      expect(html).not.toContain("data-conversation-alive-fresh");
    }
    expect(render(ConversationDockRow, { props: { ...props, status: { kind: "offline", clock: null } } }).body).not.toContain("is-turning");
    expect(render(TurnAnchor, { props: { durationSeconds: 30 } }).body).not.toContain("is-turning");
  });
});

describe("a message's system lines", () => {
  it("a message that was not delivered says so on one line under its bubble: the reason, then its menu", () => {
    const sentence = "codex app-server exited with code 1 before it accepted the prompt";
    const html = draw({ ...base, kind: "prompt_refused", reason: "backend_did_not_start", sentence });
    expect(html).not.toContain("is-failed");
    const bubble = html.slice(html.indexOf("data-conversation-bubble"), html.indexOf("message-status-window"));
    expect(bubble).not.toContain("c2-undelivered");
    const line = html.slice(html.indexOf('class="c2-undelivered'));
    expect(line).toContain('role="alert"');
    expect(line).toMatch(/Not delivered. The backend did not start<\/span>/);
    // A missing agent has its name and the next step in the line. Another model helps only where
    // the machine has another agent.
    const missing = (refusalCode: "agent_not_installed" | "no_agent_installed") => {
      const row = { ...base, kind: "prompt_refused" as const, reason: "backend_did_not_start" as const, refusalCode,
        sentence: "Codex is not installed on this machine. Install it in Settings, Backends." };
      expect(draw(row)).toMatch(/\. Codex is not installed on this machine\. Install it in Settings, Backends<\/span>/);
      return promptOutcomeStatus(row).action;
    };
    expect(missing("agent_not_installed")).toBe("choose-model");
    expect(missing("no_agent_installed")).toBeNull();
    expect(html).not.toContain("data-conversation-status-details");
    expect(line).toContain('aria-haspopup="menu"');
    expect(html).not.toMatch(/callout|has-callout/);
    expect(html).not.toContain("data-conversation-system-line");
  });

  it("a message the offline machine turned away offers one Try again, the rest in its menu", () => {
    const local: SentMessage = { messageId: "m1", restored: false, conversationId: "c", content: words, senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: 1,
      fate: { kind: "refused", reason: "The machine is offline", detail: "Waiting for Build host", machineOffline: true } };
    const html = render(UserMessage, { props: { local, conversationId: "c", ownSenderLabel: "owner", onSendAgain: () => undefined } }).body;
    expect(html).not.toContain("is-failed");
    expect(html).toMatch(/Not delivered. The machine is offline/);
    expect(html).toMatch(/data-conversation-held-send-again="m1"[^>]*>Try again</);
    expect(html).not.toContain("data-conversation-held-stop-drawing");
    expect(html).toContain('title="Waiting for Build host"');
  });

  // Risk: a steer that changes the model waits, and nothing says why or offers the switch.
  it("only a waiting steer that changes the model has a line, which names the switch and offers Send now", () => {
    const actions = { running: () => true, canSteer: () => true, models: () => [], discard: () => undefined, promote: () => undefined, editHeld: () => undefined, canEditHeld: () => true } satisfies TranscriptSendActions;
    const waiting = (selection_change: { model: string; reasoning_effort: string | null } | null) => {
      const { messages: [local] } = reduceSentMessages({ messages: [], settledIds: [] }, { kind: "view", conversationId: "c", drawn: new Set(), pending: [], shownInLenses: () => ["full"],
        held: [{ held_prompt_id: "h", sender_message_id: "m", sender_label: "owner", sent_at_unix_milliseconds: 1, requested_mode: "steer", queue_reason: "run_change", text: "words", selection_change }] });
      return render(UserMessage, { props: { local, conversationId: "c", ownSenderLabel: "owner" }, context: new Map([[TRANSCRIPT_SEND_ACTIONS, actions]]) }).body.replace(/<!--.*?-->/g, "");
    };
    const html = waiting({ model: "claude-opus-5-6", reasoning_effort: "high" });
    expect(html).toContain("Switches to Claude Opus 5.6 High when this turn ends");
    expect(html).toMatch(/data-conversation-held-switch[^>]*>Send now to switch</);
    expect(waiting(null)).not.toContain("data-conversation-held-switch");
    // Ordinary and steered messages have no status line.
    expect(draw({ ...base, kind: "prompt", mode: "queue", sentAtUnixMilliseconds: 1000 })).not.toContain("data-conversation-system-line");
    expect(draw({ ...base, kind: "prompt", mode: "steer", sentAtUnixMilliseconds: 1000 })).not.toContain("data-conversation-system-line");
  });

  it("a message from another agent is \"Message received\" from its Ticket's title, or from Chief", () => {
    const fromTicket = { ...base, kind: "prompt" as const, mode: "queue" as const, sentAtUnixMilliseconds: 1000,
      senderLabel: 'Worker on "Fix the composer" (ticket t_1), under Chief', sender: { kind: "ticket", id: "t_1" } };
    read.data = undefined;
    expect(draw(fromTicket)).toMatch(/Message received<\/span>[^]*data-conversation-item-preview[^>]*>from Fix the composer</);
    read.data = { title: "Keep the composer height steady" };
    expect(draw(fromTicket)).toMatch(/data-conversation-item-preview[^>]*>from Keep the composer height steady</);
    const fromChief = draw({ ...fromTicket, senderLabel: "Chief", sender: { kind: "chief", id: "chief" } });
    expect(fromChief).toMatch(/data-conversation-item-preview[^>]*>from The Boss</);
    expect(fromChief).toContain('aria-expanded="false"');
    expect(fromChief).not.toContain("markdown-host");
    expect(fromChief).not.toContain("c2-bubble");
    expect(fromChief).not.toContain("data-conversation-system-mark");
    const refused = draw({ ...fromTicket, kind: "prompt_refused" as const, reason: "backend_rejected_prompt" as const,
      sentence: "The agent was busy." });
    expect(refused).toMatch(/cv-item-label[^>]*>Message<\/span>/);
    expect(refused).toMatch(/data-conversation-item-ended[^>]*>Not delivered</);
    expect(refused).toContain('aria-expanded="false"');
    expect(refused).not.toContain("Message received");
    expect(refused).not.toContain("data-conversation-message-status");
  });
});

// The gaps between rows follow the server's turns. The hover row (time and Copy) always stands
// 4 px under its message and is 24 px tall, so whatever follows a message stands at least a
// turn's gap (32) below it: the row never covers the next item, whatever that item is.
describe("the gaps between rows", () => {
  function rhythms(items: ConversationViewItem[], status: Partial<ConversationViewStatus> = {}) {
    const reader = {
      id: "c", lens: "full", coverage: 9, entryPhase: "ready", restorationAnchor: null, restorationAttempt: 0,
      pages: [{ conversation_id: "c", protocol_version: 1, projection_version: 1, lens: "full", scope: { kind: "timeline", key: null }, items, older: null, newer: null, body_bytes: 0 }],
      status: { turn_key: null, pending_permission: null, pending_user_input: null, ...status }, discardedBodies: 0, openTools: new SvelteSet<string>(),
      isExpanded: () => false, expand: async () => {}, load: async () => {}, textBodyReady: () => {}, failTextRestoration: () => {}, body: async () => "", receipts: async () => ({ receipts: [] })
    } as unknown as ConversationViewReader;
    const html = render(ProjectedTranscript, { props: { reader, controller: new ThreadController(() => reader.lens === "focus"), models: [], ownSenderLabel: "owner" } }).body;
    return { html, gaps: [...html.matchAll(/data-conversation-view-key="([^"]+)"[^>]*data-rhythm="([^"]+)"/g)].map(([, key, rhythm]) => `${key}:${rhythm}`) };
  }
  const row = (key: string, sequence: number, turn: string | null, value: { kind: string; [field: string]: unknown }): ConversationViewItem => ({
    kind: "row", key, row_kind: value.kind, sender_message_id: null, source_sequence: sequence,
    order: { sequence, slot: 0 }, changed_through_sequence: sequence, created_at: 1, turn_key: turn, work_group_key: null,
    fold_rule: "never", body: { kind: "inline", value }
  } as unknown as ConversationViewItem);
  const turn = (sequence: number, latest: string, settled = true): ConversationViewItem => ({
    kind: "turn", key: `turn:e${sequence}`, order: { sequence, slot: 1 }, changed_through_sequence: sequence, settled, stopped: false,
    started_at_unix_milliseconds: 1000, ending: "completed", duration_seconds: 16, tool_call_count: 0, folded_message_count: 0,
    latest_message_key: latest, is_latest: false
  } as ConversationViewItem);
  const text = (words: string) => [{ piece: "text", text: words }];
  const fromAgent = (words: string) => ({ kind: "prompt", content: text(words), sender_label: "Release notes draft",
    sender: { kind: "ticket", id: "t_release" }, mode: "steer", sent_at_unix_milliseconds: 1000 });
  const sent = (words: string) => ({ kind: "message_to_agent", content: text(words), recipient: { kind: "ticket", id: "t_settings" }, delivery_failure: null });
  const said = (words: string) => ({ kind: "agent_message", content: text(words), to_owner: true });
  it("keeps one turn's rows together and sets apart only the person's messages, the room under a message, and a new turn", () => {
    const { html, gaps } = rhythms([
      row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 }),
      turn(1, "e7"), row("e2", 2, "turn:e1", sent("Where are you?")), row("e3", 3, "turn:e1", sent("Where are you?")),
      row("e4", 4, "turn:e1", fromAgent("In review.")), row("e5", 5, "turn:e1", sent("And you?")),
      row("e6", 6, "turn:e1", said("Both are moving.")), row("e7", 7, "turn:e1", said("One waits on a test.")),
      row("e8", 8, null, fromAgent("Is the build green?")), turn(8, "e9"), row("e9", 9, "turn:e8", said("It is green.")),
    ], { rest: {} } as Partial<ConversationViewStatus>);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(5);
    expect(html).not.toMatch(/Where are you|In review|And you|Is the build green/);
    expect(gaps).toEqual(["e1:first", "e2:turn", "e3:row", "e4:row", "e5:row", "e6:block", "e7:break", "turn:e1:turn", "e8:turn", "e9:block", "turn:e8:turn"]);
  });
  it("keeps a sender-less refused message from another agent, and a line outside every turn, with the turn's rows", () => {
    const { gaps } = rhythms([
      row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 }),
      turn(1, "e5"), row("e2", 2, "turn:e1", sent("Where are you?")),
      row("e3", 3, "turn:e1", { kind: "prompt_refused", content: text("In review."), sender_label: "Release notes draft", reason: "backend_rejected_prompt", refusal_detail: null }),
      row("e4", 4, null, { kind: "system_notice", notice_text: "Claude could not save conversation history." }),
      row("e5", 5, "turn:e1", sent("And you?")),
    ], { rest: {} } as Partial<ConversationViewStatus>);
    expect(gaps).toEqual(["e1:first", "e2:turn", "e3:row", "e4:row", "e5:row", "turn:e1:block"]);
  });
  it("stands the agent's text still arriving a turn's gap under a message and a block's gap under a row", () => {
    const own = row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 });
    const live = { rest: {}, live_output: { runtime_epoch: "r", turn_key: "turn:e1", version: 1, byte_count: 5, reference: { body_id: "live", version: "v1" } } } as unknown as Partial<ConversationViewStatus>;
    const gapOf = (items: ConversationViewItem[]) => rhythms(items, live).gaps.find(gap => gap.startsWith("live-output:"));
    expect(gapOf([own, turn(1, "e2", false), row("e2", 2, "turn:e1", sent("Where are you?"))])).toBe("live-output:block");
    expect(gapOf([own, turn(1, "e2", false), row("e2", 2, "turn:e1", said("Both are moving."))])).toBe("live-output:turn");
  });
});
