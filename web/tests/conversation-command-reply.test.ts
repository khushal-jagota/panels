import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { transcriptWithOpenLine } from "./support/openedLine";
import { rowForBody } from "../src/lib/conversation/view/presentation";

describe("command reply", () => {
  it("draws the backend's reply as a Command row that holds its whole text", () => {
    const row = rowForBody(
      { key: "e2", source_sequence: 2, created_at: 2 },
      {
        kind: "command_reply",
        reply_text: "Goal: ship the fix\nactive · 0 tokens",
      },
    );
    const html = render(transcriptWithOpenLine(), {
      props: {
        lens: "focus",
        conversationId: "c",
        commandName: "/goal",
        projectedItems: [
          { kind: "row", key: row.key, row, behindTheFoldOf: null },
        ],
      },
    }).body;
    expect(html).toContain('data-conversation-row="command_reply"');
    expect(html).toMatch(/>Command<\/span>.*>\/goal<\/span>/s);
    expect(html).toContain("Goal: ship the fix\nactive · 0 tokens");
  });
});

it("draws a system notice as a Model row of its own identity", () => {
  const row = rowForBody(
    { key: "e3", source_sequence: 3, created_at: 3 },
    {
      kind: "system_notice",
      notice_text: "Automatic compaction did not finish.\nRun /compact before the next step.",
    },
  );
  expect(row).toMatchObject({
    kind: "system_notice",
    noticeText: "Automatic compaction did not finish.\nRun /compact before the next step.",
  });
  const html = render(ConversationTranscript, {
    props: {
      lens: "focus",
      conversationId: "c",
      projectedItems: [
        { kind: "row", key: row.key, row, behindTheFoldOf: null },
      ],
    },
  }).body;
  expect(html).toContain('data-conversation-row="system_notice"');
  expect(html).toContain(">Model</span>");
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain("Automatic compaction did not finish.");
});

it("draws a background task as one row that runs, then completes", () => {
  const rows = [
    rowForBody(
      { key: "e2", source_sequence: 2, created_at: 2 },
      {
        kind: "background_task_started",
        task_id: "t1",
        task_description: "Check tests",
        task_status: null,
        launches_subagent: false,
      },
    ),
    rowForBody(
      { key: "e3", source_sequence: 3, created_at: 3 },
      {
        kind: "background_task_ended",
        task_id: "t1",
        task_description: "Check tests",
        task_status: "completed",
      },
    ),
  ];
  const html = render(ConversationTranscript, {
    props: {
      lens: "full",
      conversationId: "c",
      projectedItems: rows.map((row) => ({
        kind: "row" as const,
        key: row.key,
        row,
        behindTheFoldOf: null,
      })),
    },
  }).body;
  expect(html).toContain('data-conversation-task-status="running"');
  expect(html).toContain('data-conversation-task-status="completed"');
  expect(html.match(/>Background task<\/span>/g)).toHaveLength(2);
  expect(html).not.toContain("Background task started");
  const gone = render(ConversationTranscript, {
    props: {
      lens: "full",
      conversationId: "c",
      taskGone: true,
      projectedItems: [{ kind: "row" as const, key: rows[0]!.key, row: rows[0]!, behindTheFoldOf: null }],
    },
  }).body;
  expect(gone).toContain('data-conversation-task-status="gone"');
  expect(gone).not.toContain("data-conversation-live-mark");
});

it("draws safety refusals as Safety check blocked rows, with any reason closed", () => {
  const rows = [
    rowForBody({ key: "a", source_sequence: 1, created_at: 1 }, { kind: "safety_check_refused", tool_call_id: "a", tool_name: "Bash", reason: "Blocked by classifier" }),
    rowForBody({ key: "b", source_sequence: 2, created_at: 2 }, { kind: "safety_check_refused", tool_call_id: "b", tool_name: "Read", reason: null }),
  ];
  const html = render(ConversationTranscript, { props: {
    lens: "full", conversationId: "c",
    projectedItems: rows.map(row => ({ kind: "row" as const, key: row.key, row, behindTheFoldOf: null })),
  } }).body;
  expect(html.match(/>Safety check blocked<\/span>/g)).toHaveLength(2);
  expect(html).not.toContain("Blocked by classifier");
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
});
