import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { SvelteSet } from "svelte/reactivity";
import ProjectedTranscript from "../src/components/conversation/view/ProjectedTranscript.svelte";
import { ThreadController } from "../src/components/conversation/viewport/threadController.svelte";
import type {
  ConversationViewItem,
  ConversationViewPage,
  ConversationViewStatus,
  ViewHistoryScope,
  ViewWorkGroupCallSummary
} from "../src/lib/conversation/view/contracts";
import type { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";
import { executorAnswerSentence, executorAskUncertain } from "../src/lib/conversation/executorEvidence";
import { presentTense, toolCallSentence } from "../src/lib/conversation/whatHappened";

const turn = (settled: boolean): ConversationViewItem => ({
  kind: "turn", key: "turn:e1", order: { sequence: 1, slot: 1 }, changed_through_sequence: 5,
  settled, stopped: false, started_at_unix_milliseconds: 100_000, ending: settled ? "completed" : null,
  duration_seconds: settled ? 420 : null, tool_call_count: 2, folded_message_count: 0,
  latest_message_key: null, is_latest: true
});
const group: ConversationViewItem & { kind: "work_group" } = {
  kind: "work_group", key: "work:e2", order: { sequence: 2, slot: 0 }, changed_through_sequence: 4,
  turn_key: "turn:e1", entry_count: 2, latest_entry_key: "e3", settled: true
};
const tool = (sequence: number, command: string, status: "completed" | "failed" | "running" = "completed"): ConversationViewItem => ({
  kind: "row", key: `e${sequence}`, row_kind: "tool_call", order: { sequence, slot: 1 },
  source_sequence: sequence, sender_message_id: null, changed_through_sequence: sequence,
  created_at: sequence, turn_key: "turn:e1", work_group_key: "work:e2", fold_rule: "work",
  body: { kind: "inline", value: {
    kind: "tool_call", tool_call_id: `t${sequence}`, title: command, tool_kind: "execute",
    detail: status === "failed" ? "1 error" : "ok", started_detail: "/w", capped_detail_sequence: null, status
  } }
} as ConversationViewItem);

function page(scope: ViewHistoryScope, items: ConversationViewItem[]): ConversationViewPage {
  return {
    conversation_id: "c", protocol_version: 1, projection_version: 1, lens: "focus",
    scope, items, older: null, newer: null, body_bytes: 0
  };
}

function draw(options: { tasks?: ConversationViewItem[]; later?: boolean; expanded: boolean; settled?: boolean; status?: Partial<ConversationViewStatus>; lens?: ConversationViewPage["lens"]; failed?: boolean; running?: boolean; calls?: boolean; summary?: ViewWorkGroupCallSummary }) {
  const expanded = new Set(options.expanded ? ["turn:turn:e1"] : []);
  const pages = [
    page({ kind: "timeline", key: null }, [turn(options.settled ?? true), ...options.tasks ?? [], ...options.later ? [{ ...turn(true), key: "turn:e9", order: { sequence: 9, slot: 1 }, duration_seconds: 60 } as ConversationViewItem] : []]),
    page({ kind: "turn", key: "turn:e1" }, [options.summary ? { ...group, call_summary: options.summary } : group]),
    ...options.calls === false ? [] : [page({ kind: "work_group", key: "work:e2" }, [tool(3, "npm run check", options.failed ? "failed" : "completed"), tool(4, "git status", options.running ? "running" : "completed")])]
  ];
  const reader = {
    id: "c", lens: options.lens ?? "focus", pages, coverage: 5, entryPhase: "ready",
    status: { rest: {}, turn_key: "turn:e1", pending_permission: null, pending_user_input: null, ...options.status },
    restorationAnchor: null, restorationAttempt: 0, discardedBodies: 0, openTools: new SvelteSet<string>(),
    isExpanded: (scope: ViewHistoryScope) => expanded.has(`${scope.kind}:${scope.key}`),
    expand: async () => {}, load: async () => {}, textBodyReady: () => {}, failTextRestoration: () => {},
    body: async () => ""
  } as unknown as ConversationViewReader;
  return render(ProjectedTranscript, {
    props: { reader, controller: new ThreadController(() => reader.lens === "focus"), models: [], ownSenderLabel: null }
  }).body;
}

describe("Focus is focus: no tool activity at all", () => {
  it("shows the subagent but keeps its child, tool calls and counts off the timeline", () => {
    const task = (sequence: number, parent_task_key?: string): ConversationViewItem => ({
      kind: "row", key: `e${sequence}`, row_kind: "background_task_started", order: { sequence, slot: 0 },
      source_sequence: sequence, sender_message_id: null, changed_through_sequence: sequence,
      created_at: sequence, turn_key: "turn:e1", work_group_key: null, fold_rule: "never", parent_task_key,
      body: { kind: "inline", value: {
        kind: "background_task_started", task_id: `t${sequence}`, task_description: "Check results",
        launches_subagent: !parent_task_key, task_status: parent_task_key ? "stopped" : "completed"
      } }
    });
    const child = task(6, "e5");
    expect(draw({ expanded: false, tasks: [child] })).toContain(">Stopped</span>");
    for (const expanded of [false, true]) {
      const html = draw({ expanded, tasks: [task(5), child] });
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain(">Subagent</span>");
      expect(html).not.toContain(">Background task</span>");
      expect(html).not.toContain(">Stopped</span>");
      expect(html).not.toContain("tool call");
      expect(html).not.toContain('data-conversation-row="tool_call"');
      expect(html).not.toContain("data-conversation-work-summary");
      expect(html).not.toContain("data-conversation-turn-fold");
      expect(html).not.toContain("npm run check");
    }
  });

  it("shows the live clock only in Focus, pauses it for asks and keeps earlier work at its own gap", () => {
    const states: Partial<ConversationViewStatus>[] = [
      { activity: "working" },
      { activity: "waiting_for_you", pending_permission: { kind: "permission", request_id: "a1" } as ConversationViewStatus["pending_permission"] }
    ];
    for (const lens of ["focus", "full"] as const) {
      for (const status of states) {
        const html = draw({ expanded: false, settled: false, running: true, lens, status });
        const active = lens === "focus" && status.activity === "working";
        expect(html.includes("data-conversation-turn")).toBe(active);
        expect(html.includes("Working")).toBe(active);
      }
      const held = draw({ expanded: false, lens, status: { activity: "background", rest: { background_work: { key: "turn:e1" } } } as Partial<ConversationViewStatus> });
      expect(held.includes("data-conversation-turn")).toBe(lens === "focus");
      // Risk: A later turn's gap opens under an earlier turn whose background work still runs,
      // with no line to say why.
      const html = draw({ expanded: false, lens, later: true, status: { activity: "background", rest: { background_work: { key: "turn:e1", duration_seconds: null } } } as Partial<ConversationViewStatus> });
      expect([...html.matchAll(/data-conversation-turn-label="?"?[^>]*>([^<]*)</g)].map(m => m[1])).toEqual(["Working", "Worked for 1m"]);
    }
  });
});

describe("a finished turn's line", () => {
  // Risk: "Worked for" goes back over the turn's work instead of ending the turn.
  // Risk: Quiet turns stack their lines, or a line crosses something that is drawn.
  it("ends the turn after its work in Full, and is shared by quiet turns in Focus and Team", () => {
    const html = draw({ expanded: false, lens: "full" });
    expect(html).toContain("Worked for 7m");
    expect(html.indexOf("data-conversation-turn-label")).toBeGreaterThan(html.indexOf("data-conversation-work-group"));

    const later = (sequence: number, changes: object = {}): ConversationViewItem =>
      ({ ...turn(true), key: `turn:e${sequence}`, order: { sequence, slot: 1 }, duration_seconds: 60, ...changes } as ConversationViewItem);
    const row = (sequence: number, turn_key: string, body: Record<string, unknown> & { kind: string }): ConversationViewItem => ({
      kind: "row", key: `e${sequence}`, row_kind: body.kind, order: { sequence, slot: 0 }, source_sequence: sequence, sender_message_id: null,
      changed_through_sequence: sequence, created_at: sequence, turn_key, work_group_key: null, fold_rule: "never", body: { kind: "inline", value: body }
    } as ConversationViewItem);
    const thread = [
      later(10), later(12),
      later(14), row(15, "turn:e14", { kind: "background_task_started", task_id: "t", task_description: "Check results", launches_subagent: true, task_status: "completed" }),
      later(16, { ending: "interrupted", stopped: true }), row(17, "turn:e16", { kind: "turn_ended", ending: "interrupted", error_summary: null }),
      later(18), later(20),
      later(22, { ending: "failed" }), row(23, "turn:e22", { kind: "turn_ended", ending: "failed", error_summary: "The model stopped" }),
      later(24), later(26), later(28)
    ];
    const lines = (lens: "focus" | "team" | "full", items: ConversationViewItem[]) =>
      [...draw({ expanded: false, lens, tasks: items }).matchAll(/data-conversation-turn-label="?"?[^>]*>([^<]*)<|>(Subagent|Stopped[^<]*)<|(role="alert")/g)]
        .map(match => match[1] ?? match[2] ?? "failure");
    const focus = ["Worked 3 times for 9m", "Subagent", "Worked for 1m", "Stopped after 1m", "Worked 2 times for 2m", "failure", "Worked 3 times for 3m"];
    expect(lines("focus", thread)).toEqual(focus);
    // Team still draws a failed turn's own line under its failure.
    expect(lines("team", thread)).toEqual([...focus.slice(0, 6), "Worked for 1m", focus[6]]);
    expect(lines("full", thread).filter(line => line.startsWith("Worked"))).toEqual(["Worked for 7m", ...Array(9).fill("Worked for 1m")]);

    const running = later(30, { settled: false, ending: null, duration_seconds: null });
    expect(lines("focus", [...thread, running])).toEqual(focus);
    expect(lines("focus", [...thread, later(30)])).toEqual([...focus.slice(0, 6), "Worked 4 times for 4m"]);
  });
});

describe("Full keeps each run of tool calls behind one summary", () => {
  it("starts closed: the summary says what the run did and no row is drawn", () => {
    const html = draw({ expanded: false, lens: "full" });
    expect(html).toContain("data-conversation-work-summary");
    expect(html).toContain("Ran 2 commands");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-conversation-row="tool_call"');
  });

  it("says what a closed run did and a failure in words, from the server's count before any call is at hand", () => {
    const html = draw({ expanded: false, lens: "full", calls: false, summary: { kinds: [{ kind: "execute", count: 2 }], failed_count: 1 } });
    expect(html).toContain("Ran 2 commands");
    expect(html).toContain("1 failed");
    expect(html).not.toContain("2 tool calls");
    // A closed run never hides a failure, also when its calls are here.
    const held = draw({ expanded: false, lens: "full", failed: true });
    expect(held).toContain("1 failed");
    expect(held).toContain('data-conversation-work-failed="true"');
  });

  it("says the step that is running now, in the present tense", () => {
    const html = draw({ expanded: false, lens: "full", settled: false, running: true });
    expect(html).toContain("Running");
    expect(html).toContain("git status");
    expect(html).not.toContain("2 steps");
  });
});

describe("an answer that reached the machine", () => {
  it("leaves no line of its own; only pending or unconfirmed answers say anything", () => {
    expect(executorAnswerSentence("applied")).toBeNull();
    expect(executorAnswerSentence("saved", "Mac 1")).toBe("Answer saved at home; delivery to Mac 1 is pending.");
    expect(executorAnswerSentence("saved", "Mac 1", true)).toBe("Decline saved at home; delivery to Mac 1 is pending.");
    expect(executorAskUncertain("Studio")).toBe("This request is still pending. Its current availability on Studio is unknown.");
    expect(executorAnswerSentence("unconfirmed")).not.toBeNull();
  });
});

describe("the rest line's tool sentence", () => {
  it("says a call that is still running as it happens, and an ended one in the past", () => {
    const row = {
      key: "e1", kind: "tool_call" as const, sequence: 1, createdAt: 1, toolCallId: "t", title: "bash -lc 'npm test'",
      toolKind: "execute", detail: null, startedDetail: "/w", cappedDetailSequence: null, progress: null
    };
    expect(toolCallSentence({ ...row, status: "running" })).toBe("Running npm test");
    expect(toolCallSentence({ ...row, status: "failed" })).toBe("Ran npm test");
    expect(toolCallSentence({ ...row, status: "completed", detail: "ok" })).toBe("Ran npm test");
    expect(presentTense("Searched for TODO")).toBe("Searching for TODO");
    expect(presentTense("Read store.ts")).toBe("Reading store.ts");
    expect(presentTense("Updated to-dos 2 of 5 done")).toBe("Updating to-dos 2 of 5 done");
    expect(presentTense("Bash")).toBe("Bash");
    expect(presentTense("Reader mode")).toBe("Reader mode");
  });
});
