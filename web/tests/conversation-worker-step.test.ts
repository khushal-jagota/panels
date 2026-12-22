/** Risk: a Worker step opener draws as one "Message received from loop", Focus shows the
 * Chief's decision or the brief, or Full loses the brief. SSR proves the body reaches the
 * decision lines and that each lens keeps its part; the server test proves the split.
 * Risk: a step that did not reach the Worker reads as a failed turn or a raw code, calls the
 * Boss's decision the reader's note, or warns about a repeat that cannot happen. */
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

/** A refused opener as the live pane draws a message row. */
function drawRefused(step = opener.worker_step): string {
  const value = { ...opener, worker_step: step, kind: "prompt_refused" as const, reason: "backend_did_not_start" as const, refusal_detail: "backend_did_not_start: link to the home timed out" };
  const item = { kind: "row", key: "e4", row_kind: "prompt_refused", source_sequence: 4, created_at: 4, body: { kind: "inline", value } };
  const reader = { lens: "focus", id: "c", restorationAnchor: null };
  return render(ProjectedMessage, { props: { item, local: null, reader, ownSenderLabel: null } as never }).body;
}

describe("a Worker step opener", () => {
  it("keeps the owner's decision and its note in Focus, and every decision and the folded brief in Full", () => {
    const focus = draw("focus");
    expect(focus).toContain("Sent back Wireframe");
    expect(focus).toContain("by User");
    // The note's words render through the markdown worker, so SSR shows their place.
    expect(focus.match(/data-conversation-step-decision-note/g)).toHaveLength(1);
    expect(focus).not.toContain("Approved Plan");
    expect(focus).not.toContain("Worker brief");
    expect(focus).not.toContain("Message received");

    const full = draw("full");
    expect(full).toContain("Sent back Wireframe");
    expect(full).toContain("Approved Plan");
    expect(full).toContain("by The Boss");
    expect(full).toContain("Worker brief");
    expect(full).toContain("Work ticket t_synthetic — the brief.");
  });

  it("that did not arrive says so in plain words, in chat and on the Ticket page", () => {
    // Chat: every decision in Focus, the thread's Not delivered line, no Try again without a Ticket page.
    const html = drawRefused();
    expect(html).toContain("Approved Plan");
    expect(html).toContain("by The Boss");
    expect(html).toMatch(/Not delivered<span[^>]*>[^<]*<\/span>the Worker did not start/);
    expect(html).not.toContain(">backend_did_not_start");
    expect(html).not.toContain("This turn failed");
    expect(html).not.toContain("Try again");
    // One recorded before refused openers kept their decisions shows its brief, so its line has context.
    const older = drawRefused({ ...opener.worker_step, decisions: [], brief: "Whole opener" });
    expect(older).toContain("Worker brief");
    expect(older).toContain("the Worker did not start");

    // Ticket page: who decided what, never "your note", and the repeat warning only when it may have arrived.
    const bossApproval = (status: UnresolvedDecisionFeedback["status"]): UnresolvedDecisionFeedback => ({
      decision_id: "d1", status, message: "Chief approved the Brief proposal.",
      decision: "approve", field_label: "Brief", decided_by: { kind: "chief", id: "chief" }, decided_by_label: "Chief",
    });
    expect(workerErrorWords("could not start (backend_did_not_start)", [bossApproval("refused")], "Mac 1")).toEqual({
      line: "The Worker could not start.",
      body: ["Mac 1 did not start the Worker.", "The Boss's approval of Brief did not reach it."],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    // A cause that the person can cure takes the line, and names the machine and the cure.
    const cause = (reason: string) => workerErrorWords(`could not start (${reason}`, [], "Mac 1");
    expect(cause("git_missing): Git is missing on Studio server.")).toMatchObject({
      line: "Git is missing on Studio server.",
      body: ["The Worker could not start. Install Git there, then press Restart and retry."],
      warn: null,
    });
    expect(cause("github_not_connected): GitHub is not connected on Mac no. 2. The Worker could not get acorn-books/shop.")).toMatchObject({
      line: "GitHub is not connected on Mac no. 2.",
      body: ["The Worker could not get acorn-books/shop."],
      action: { kind: "connect_github", words: "Connect GitHub" },
    });
    expect(cause("github_other_account): Git on Studio server cannot open acorn-books/shop. Git there uses the account sam, not mira.")).toMatchObject({
      line: "Git on Studio server cannot open acorn-books/shop.",
      body: ["Git there uses the account sam."],
      action: { kind: "use_for_git", words: "Use mira instead" },
    });
    // Any other text of the machine stays in the record.
    expect(cause("backend_did_not_start): spawn claude EACCES")).toMatchObject({
      line: "The Worker could not start.", body: ["Mac 1 did not start the Worker."],
    });
    const uncertain = workerErrorWords("delivery uncertain", [bossApproval("uncertain")], "Mac 1");
    expect(uncertain.line).toBe("The Boss's approval of Brief may not have reached the Worker.");
    expect(uncertain.warn).toBe(MAY_RECEIVE_TWICE);
    // Uncertain delivery with ZERO decision feedback keeps the duplicate-send warning with or without a separate fixed detail.
    const lineLimit = "Agent output exceeded the 50 MiB line limit. Regular Staff closed the connection.";
    const unsupported = "The installed agent CLI rejected resume without history. Update the CLI to resume this conversation.";
    expect(workerErrorWords("delivery uncertain", [], "Mac 1")).toEqual({
      line: "The latest message may not have reached the Worker.",
      body: ["Mac 1 lost contact while it was sent."],
      warn: MAY_RECEIVE_TWICE, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords("delivery uncertain", [], "Mac 1", lineLimit)).toEqual({
      line: "The latest message may not have reached the Worker.",
      body: ["Mac 1 lost contact while it was sent.", lineLimit],
      warn: MAY_RECEIVE_TWICE, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`could not start (output_line_limit): ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "The Worker could not start.",
      body: [lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`could not start (resume_option_unsupported): ${unsupported}`, [], "Mac 1")).toEqual({
      line: "The Worker could not start.",
      body: [unsupported],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`the resume opener was refused (backend_did_not_start): ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "The Worker stopped with an error.",
      body: ["It was interrupted, and it could not pick up its work again.", lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    expect(workerErrorWords(`The recovery prompt was refused (backend_did_not_start). ${lineLimit}`, [], "Mac 1")).toEqual({
      line: "The Worker stopped with an error.",
      body: [lineLimit],
      warn: null, retry: { label: "Restart and retry", busyLabel: "Restarting…", request: {} },
    });
    // An uncertain recovery keeps the duplicate-send warning and shows only a fixed cause.
    for (const [detail, shown] of [[lineLimit, [lineLimit]], ["command-id-1", []]] as const)
      expect(workerErrorWords(`Recovery delivery is uncertain. ${detail}`, [], "Mac 1")).toEqual({
        line: "The latest message may not have reached the Worker.",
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
