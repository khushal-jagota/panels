/**
 * Risk: A Worker step opener draws as one Message received from loop, Focus shows the Chief's
 * decision or the brief, or Full loses the brief.
 */
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import ProjectedMessage from "../src/components/conversation/view/ProjectedMessage.svelte";
import { rowForBody } from "../src/lib/conversation/view/presentation";
import { commandErrorWords, MAY_RECEIVE_TWICE, workerErrorWords } from "../src/lib/workerError";
import type { UnresolvedDecisionFeedback } from "../src/lib/ticketWorkspace/contracts";

vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => ({ data: undefined }) }));

const decisions = [
  { decision: "send_back" as const, field_label: "Wireframe", decided_by: { kind: "owner" as const, id: "owner" }, decided_by_label: "Khushal",
    note: "Make it one line.", attachments: [], in_focus: true },
  { decision: "approve" as const, field_label: "Plan", decided_by: { kind: "chief" as const, id: "chief" }, decided_by_label: "Chief",
    note: null, attachments: [], in_focus: false },
];
const opener = { content: [{ piece: "text" as const, text: "Whole opener" }], sender_label: "loop", sender: null,
  worker_step: { decisions, brief: "Work ticket t_synthetic — the brief.", brief_attachments: [] } };

function draw(lens: "focus" | "full"): string {
  const row = rowForBody({ key: "e4", source_sequence: 4, created_at: 4 }, { ...opener, kind: "prompt", mode: "queue", sent_at_unix_milliseconds: 4000 });
  return render(ConversationTranscript, {
    props: { lens, conversationId: "c", projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }] },
  }).body;
}

function drawRefused(step = opener.worker_step): string {
  const value = { ...opener, worker_step: step, kind: "prompt_refused" as const, reason: "backend_did_not_start" as const, refusal_detail: "backend_did_not_start: link to the home timed out" };
  const item = { kind: "row", key: "e4", row_kind: "prompt_refused", source_sequence: 4, created_at: 4, body: { kind: "inline", value } };
  const reader = { lens: "focus", id: "c", restorationAnchor: null };
  return render(ProjectedMessage, { props: { item, local: null, reader, ownSenderLabel: null } as never }).body;
}

describe("a Worker step opener", () => {
  it("keeps the owner's decision, with its note closed, in Focus, and every decision and the folded brief in Full", () => {
    const focus = draw("focus");
    expect(focus).toContain("Sent back Wireframe");
    expect(focus).toContain("by you");
    expect(focus.match(/aria-expanded="false"/g)).toHaveLength(1);
    expect(focus).not.toContain("data-conversation-message-words");
    expect(focus).not.toContain("Approved Plan");
    expect(focus).not.toContain("Task brief");
    expect(focus).not.toContain("Message received");

    const full = draw("full");
    expect(full).toContain("Sent back Wireframe");
    expect(full).toContain("Approved Plan");
    expect(full).toContain("by The Boss");
    expect(full).toContain("Task brief");
    expect(full).toContain("Work ticket t_synthetic — the brief.");
  });

  it("that did not arrive says so in plain words, in chat and on the Ticket page", () => {
    const html = drawRefused();
    expect(html).toContain("Approved Plan");
    expect(html).toContain("by The Boss");
    expect(html).toMatch(/Not delivered<\/span>[^]*The task did not start/);
    expect(html).not.toContain(">backend_did_not_start");
    expect(html).not.toContain("This turn failed");
    expect(html).not.toContain("Try again");
    const older = drawRefused({ ...opener.worker_step, decisions: [], brief: "Whole opener" });
    expect(older).toContain("Task brief");
    expect(older).toContain("The task did not start");

    const bossApproval = (status: UnresolvedDecisionFeedback["status"]): UnresolvedDecisionFeedback => ({
      decision_id: "d1", status, message: "Chief approved the Brief proposal.",
      decision: "approve", field_label: "Brief", decided_by: { kind: "chief", id: "chief" }, decided_by_label: "Chief",
    });
    expect(workerErrorWords("could not start (backend_did_not_start)", [bossApproval("refused")], "Mac 1")).toEqual({
      line: "This task couldn’t start.",
      body: ["Mac 1 did not start the task.", "The Boss’s approval of Brief did not reach it."],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    // A cause that the person can cure takes the line, and names the machine and the cure.
    const cause = (reason: string) => workerErrorWords(`could not start (${reason}`, [], "Mac 1");
    expect(cause("git_missing): Git is missing on Studio server.")).toMatchObject({
      line: "Git is missing on Studio server.",
      body: ["This task couldn’t start. Install Git there, then press Restart and retry."],
      warn: null,
    });
    expect(cause("github_not_connected): GitHub is not connected. The Worker could not get acorn-books/shop.")).toMatchObject({
      line: "GitHub is not connected.",
      body: ["This task could not get acorn-books/shop."],
      action: "Connect GitHub",
    });
    for (const [name, line, body, rest = ""] of [
      ["account_not_signed_in", 'The account "Work" is not signed in on Mac no. 2.', "This task couldn’t start."],
      ["account_removed", 'The account "Work" was removed.', "Choose another account, then press Restart and retry."],
      ["account_not_in_cloud", 'A cloud computer cannot use the account "Work".', 'Choose the account "Personal" here, then press Restart and retry.', ' Choose the account "Personal" (--account "Personal").'],
      ["machine_code_old", "Update Regular Staff on Mac no. 2 first.", "This task couldn’t start."],
    ]) expect(cause(`${name}): ${line}${rest}`)).toMatchObject({ line, body: [body] });
    // Any other text of the machine stays in the record.
    expect(cause("backend_did_not_start): spawn claude EACCES")).toMatchObject({
      line: "This task couldn’t start.", body: ["Mac 1 did not start the task."],
    });
    const limit = "Codex is at its usage limit. It resets on 26 December at 14:00 UTC.";
    expect(workerErrorWords(`the turn failed: ${limit}`, [], "Mac 1").body).toEqual([
      limit, "Press Restart and retry after the limit resets. Another Codex model does not help, but a backend that does not use this account can, in a new conversation."]);
    expect(workerErrorWords("the turn failed: Claude is at its usage limit for this model.", [], "Mac 1").body).toEqual([
      "Claude is at its usage limit for this model.", "Choose another model in the conversation, or press Restart and retry after the limit resets."]);
    // A sentence with an account name says that the program has several, so another one is a way on.
    expect(workerErrorWords('the turn failed: Claude account "Work" is at its usage limit.', [], "Mac 1").body[1]).toBe(
      "Press Restart and retry after the limit resets, or choose another account. Another Claude model does not help, but a backend that does not use this account can, in a new conversation.");
    const uncertain = workerErrorWords("delivery uncertain", [bossApproval("uncertain")], "Mac 1");
    expect(uncertain.line).toBe("The Boss’s approval of Brief may not have reached the task.");
    expect(uncertain.warn).toBe(MAY_RECEIVE_TWICE);
    // Uncertain delivery with ZERO decision feedback keeps the duplicate-send warning with or without a separate fixed detail.
    const lineLimit = "Agent output exceeded the 50 MiB line limit. Regular Staff closed the connection.";
    const unsupported = "The installed agent CLI rejected resume without history. Update the CLI to resume this conversation.";
    expect(workerErrorWords("delivery uncertain", [], "Mac 1")).toEqual({
      line: "The latest message may not have reached the task.",
      body: ["Mac 1 lost contact while it was sent."],
      warn: MAY_RECEIVE_TWICE, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords("delivery uncertain", [], "Mac 1", lineLimit)).toEqual({
      line: "The latest message may not have reached the task.",
      body: ["Mac 1 lost contact while it was sent.", lineLimit],
      warn: MAY_RECEIVE_TWICE, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`could not start (output_line_limit): ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "This task couldn’t start.",
      body: [lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`could not start (resume_option_unsupported): ${unsupported}`, [], "Mac 1")).toEqual({
      line: "This task couldn’t start.",
      body: [unsupported],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    const folder = "macOS did not let Regular Staff open the working folder. On the Mac, open System Settings → Privacy & Security → Files and Folders and allow it. Then try again.";
    expect(workerErrorWords(`could not start (mac_folder_refused): ${folder}`, [], "Mac 1").body).toEqual([folder]);
    expect(workerErrorWords(`The recovery prompt was refused (backend_did_not_start). ${folder}`, [], "Mac 1").body).toEqual(["macOS did not let Regular Staff open the working folder."]);
    expect(workerErrorWords(`the resume opener was refused (backend_did_not_start): ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "This task is stuck.",
      body: ["It was interrupted, and it could not pick up its work again.", lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`The recovery prompt was refused (backend_did_not_start). ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "This task is stuck.",
      body: [lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    // An uncertain recovery keeps the duplicate-send warning and shows only a fixed cause.
    for (const [detail, shown] of [[lineLimit, [lineLimit]], ["command-id-1", []]] as const)
      expect(workerErrorWords(`Recovery delivery is uncertain. ${detail}`, [], "Mac 1")).toEqual({
        line: "The latest message may not have reached the task.",
        body: ["Mac 1 lost contact while it was sent.", ...shown],
        warn: MAY_RECEIVE_TWICE, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
      });
    // A command's reason carries its last lines and one served path. The page links the path.
    const log = "/files/tickets/t_1/artifacts/command-runs/7/log.txt";
    expect(commandErrorWords(`the command exited with status 3. Its log ends:\nE: no space. Stop\nLog: ${log}`)).toEqual({
      line: "The command failed.", body: ["The command exited with status 3."], warn: null,
      retry: { label: "Rerun", busyLabel: "Rerunning…", request: { rerun_command: true } },
      ends: "E: no space. Stop", link: { label: "Log", href: log },
    });
  });
});
