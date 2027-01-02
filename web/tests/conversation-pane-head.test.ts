import type { CloudState } from "../../server/shared/cloud";
import { cloudLineReader, cloudStatusLine, healthIsBehind } from "../src/lib/cloud/words";
import type { MachinePresence } from "../src/lib/ticketMachines";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import { askWaitingFor, conversationState, copyText, dockStatusFrom, type ConversationStateFacts, type DockStatus, interruptedFrom, paneFailureFrom, paneHeadStatus, paneTitleFor } from "../src/lib/conversation/dockPresentation";
import ConversationDockRow from "../src/components/conversation/ConversationDockRow.svelte";
import { conversationMenuRows } from "../src/lib/pageHeader/logic/conversationMenu";

const quiet: ConversationStateFacts = { readOnly: false, activityUncertain: false, activity: "idle", workerSetup: false, elapsed: null };

describe("the opened pane's top bar", () => {
  it("names who the conversation is with, from the page or else the role", () => {
    expect(paneTitleFor("Vylo pricing and launch", "Manager")).toBe("Vylo pricing and launch");
    expect(paneTitleFor("  ", "Chief")).toBe("The Boss");
    expect(paneTitleFor(null, "Worker")).toBe("Task");
  });

  it("shows one clock for the turn and its background work, leaving asks to the ask card", () => {
    expect(paneHeadStatus(quiet)).toBeNull();
    for (const activity of ["working", "background"] as const)
      expect(paneHeadStatus({ ...quiet, activity, elapsed: "2m 14s" })).toEqual({ state: "working", text: "Working for 2m 14s", mark: "spinner" });
    expect(paneHeadStatus({ ...quiet, activity: "background", waitingForChecks: true, elapsed: "2m 14s" })).toEqual({ state: "working", text: "Waiting for GitHub checks", mark: "spinner" });
    expect(paneHeadStatus({ ...quiet, activity: "waiting_for_you" })).toBeNull();
    expect(conversationState({ ...quiet, activity: "waiting_for_you", waitingFor: "approval" })).toMatchObject({ state: "waiting", text: "Needs your permission", mark: "dot" });
    expect(conversationState({ ...quiet, waitingOnPage: "approval" }).text).toBe("Needs your review");
    for (const facts of [{ workerSetup: true }, { activity: "starting" as const }])
      expect(paneHeadStatus({ ...quiet, ...facts })).toMatchObject({ state: "setting-up", text: "Setting up", mark: "spinner" });
    // A machine Regular Staff cannot read says the dock's words, with a still dot and no clock,
    // also while its setup is recorded (owner, A4 in the opened view).
    for (const facts of [{ activity: "working" as const }, { workerSetup: true }, { activity: "waiting_for_you" as const }]) {
      expect(paneHeadStatus({ ...quiet, ...facts, activityUncertain: true }))
        .toEqual({ state: "offline", text: "Machine offline", mark: "dot" });
    }
    expect(paneHeadStatus({ ...quiet, activity: "working", readOnly: true })?.text).toBe("Past conversation, read only");
  });

  it("says a failure honestly, from what last happened", () => {
    expect(paneFailureFrom({ lastBoundaryFailed: true, latestKind: "turn_ended" })).toBe("turn_failed");
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt_refused" })).toBe("not_delivered");
    expect(paneFailureFrom({ lastBoundaryFailed: true, latestKind: "prompt_refused" })).toBe("not_delivered");
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt" })).toBeNull();
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt_uncertain" })).toBeNull();
    expect(paneHeadStatus({ ...quiet, failure: "turn_failed" })).toBeNull();
    expect(conversationState({ ...quiet, failure: "turn_failed" })).toMatchObject({ state: "failed", text: "That didn’t work", mark: "alert" });
    expect(conversationState({ ...quiet, failure: "not_delivered" })).toMatchObject({ state: "undelivered", text: "Message not delivered", mark: "alert" });
    expect(paneHeadStatus({ ...quiet, failure: "turn_failed", readOnly: true })?.state).toBe("read-only");
  });

  it("reads one state in one order: waiting, failed, working, setting up, interrupted, idle", () => {
    const all = { ...quiet, activity: "waiting_for_you" as const, failure: "turn_failed" as const, workerSetup: true, interrupted: true };
    expect(conversationState(all).state).toBe("waiting");
    expect(conversationState({ ...all, activity: "working" }).state).toBe("failed");
    expect(conversationState({ ...all, activity: "working", failure: "not_delivered" }).state).toBe("undelivered");
    expect(conversationState({ ...all, activity: "background" }).state).toBe("failed");
    expect(conversationState({ ...all, activity: "background", failure: "not_delivered" }).state).toBe("undelivered");
    expect(conversationState({ ...all, activity: "working", failure: null }).state).toBe("working");
    expect(conversationState({ ...all, activity: "idle", failure: null }).state).toBe("setting-up");
    expect(conversationState({ ...all, activity: "idle", failure: null, workerSetup: false })).toMatchObject({ state: "interrupted", text: "Stopped", mark: "stop" });
    expect(conversationState(quiet)).toMatchObject({ state: "idle", text: "", mark: null });
  });

  it("knows a stopped turn from what last happened", () => {
    expect(interruptedFrom({ kind: "turn_stopped" })).toBe(true);
    expect(interruptedFrom({ kind: "turn_ended", ending: "interrupted" })).toBe(true);
    expect(interruptedFrom({ kind: "turn_ended", ending: "completed" })).toBe(false);
    expect(interruptedFrom({ kind: "prompt" })).toBe(false);
    expect(interruptedFrom(null)).toBe(false);
  });
});

describe("the dock's status line", () => {
  const clocks = { offline: false, turnClock: "2m 14s" };
  const status = (facts: Partial<ConversationStateFacts>, offline = false) =>
    dockStatusFrom({ ...clocks, offline, conversation: { ...quiet, ...facts } });
  it("says the agent's activity, whatever else waits", () => {
    expect(status({ workerSetup: true })).toEqual({ kind: "setting-up", clock: null });
    expect(status({ activity: "starting", waitingForProgram: true })).toEqual({ kind: "waiting-for-program", clock: null });
    const firstCopy = dockStatusFrom({ ...clocks, setupClock: "1m 12s", conversation: { ...quiet, workerSetup: true, firstCopy: true } });
    expect(rest(firstCopy)).toContain("Getting the code for the first time for ");
    expect(rest(firstCopy)).toContain("1m 12s");
    expect(rest(firstCopy)).toContain('data-conversation-system-mark="spinner"');
    expect(status({ activity: "working" })).toEqual({ kind: "working", clock: "2m 14s" });
    const checks = rest(status({ activity: "background", waitingForChecks: true, failure: "not_delivered" }));
    expect(checks).toContain("Waiting for GitHub checks");
    expect(checks).toContain('data-conversation-system-mark="spinner"');
    expect(checks).toContain("Message not delivered");
    expect(checks).not.toContain("2m 14s");
    const failedSend = rest(status({ activity: "background", failure: "not_delivered" }));
    expect(failedSend).toContain("Message not delivered");
    expect(failedSend).toContain("2m 14s");
    expect(status({})).toEqual({ kind: "idle", clock: null });
    for (const facts of [{ waitingOnPage: "approval" as const },
      { failure: "turn_failed" as const }, { failure: "not_delivered" as const }, { interrupted: true }]) {
      expect(status(facts)).toEqual({ kind: "idle", clock: null });
    }
    const discussion = { waitingOnPage: "answer" as const };
    expect(rest(status(discussion))).toContain("Needs your answer");
    expect(status({ ...discussion, activity: "working" }).kind).toBe("working");
    expect(status({ ...discussion, activity: "waiting_for_you", waitingFor: "approval" })).toMatchObject({ waitingFor: "approval" });
    const proposal = { waitingOnPage: "approval" as const };
    for (const activity of ["working", "background"] as const) {
      expect(status({ activity, ...proposal })).toEqual({ kind: "working", clock: "2m 14s" });
      expect(status({ activity, failure: "not_delivered" }).kind).toBe("working");
    }
    expect(status({ workerSetup: true, ...proposal }).kind).toBe("setting-up");
    expect(status({ workerSetup: true, failure: "turn_failed" }).kind).toBe("setting-up");
  });
  it("says only Machine offline while the machine cannot be read, and what a cloud computer does instead", () => {
    expect(status({ activityUncertain: true, workerSetup: true }, true)).toEqual({ kind: "offline", clock: null });
    expect(status({ activityUncertain: true, activity: "working" }, true)).toEqual({ kind: "offline", clock: null });
    const cloud = (state: CloudState, facts: Partial<ConversationStateFacts> = {}) => {
      const line = cloudStatusLine({ state, since_ms: 1, problem: null });
      return rest(dockStatusFrom({ ...clocks, offline: line === null, conversation: { ...quiet, activityUncertain: line === null, ...facts }, cloud: line && { line, clock: line.since_ms === null ? null : "18s" } }));
    };
    expect(cloud("asleep")).toContain("Asleep");
    expect(cloud("asleep")).not.toContain('data-conversation-system-mark="spinner"');
    expect(cloud("asleep", { activity: "waiting_for_you", waitingFor: "answer" })).toContain("Needs your answer");
    expect(cloud("waking", { workerSetup: true })).toMatch(/Waking the cloud computer for .*18s/);
    expect(cloud("waking")).toContain('data-conversation-system-mark="spinner"');
    expect(cloud("working")).toContain("Machine offline");
    // The page reads the cloud view and the health apart, and the older health must not say offline.
    const seen = { state: "working" as const, since_ms: 90, problem: null };
    const behind = (presence: MachinePresence | "asleep" | undefined, last_contact_at_ms: number | null) =>
      healthIsBehind(seen, { presence: presence as MachinePresence, last_contact_at_ms });
    // After a short sleep, the contact is later than the start of the presence.
    expect([behind("never", null), behind("asleep", 95), behind("not_heard_from", 40), behind("refused", 40), healthIsBehind(seen, undefined)]).toEqual([true, true, true, true, true]);
    expect([behind("present", 90), behind("refused", 95), behind("not_heard_from", 95)]).toEqual([false, false, false]);
    for (const [state, words] of [["starting", "Starting a cloud computer"], ["waking", "Waking the cloud computer"]] as const) {
      const read = cloudLineReader();
      const line = { words, since_ms: 50 };
      expect(read("a", { state, since_ms: 50, problem: null }, false)).toEqual(line);
      expect(read("a", seen, true)).toEqual(line);
      expect(read("b", seen, true)).toBeNull();
      expect(read("a", seen, false)).toBeNull();
      expect(read("a", seen, true)).toBeNull();
    }
  });
  const rest = (status: DockStatus, props: Record<string, unknown> = {}) =>
    render(ConversationDockRow, { props: { onToggle: () => {}, status, ...props } }).body.replace(/<!--[^]*?-->/g, "");
  // Risk: A running turn with an open ask read Working in the dock while the rest of the app said
  // it waits.
  it("says a running turn with an open ask waits, in the closed and the open dock row and the conversation state", () => {
    const permission = { kind: "permission" as const, request_id: "a", row_key: "e1", source_sequence: 1 };
    const input = { kind: "user_input" as const, request_id: "b", row_key: "e2", source_sequence: 2 };
    for (const pending_user_input of [null, input]) {
      const waitingFor = askWaitingFor({ pending_permission: permission, pending_user_input });
      expect(waitingFor).toBe(pending_user_input ? "answer" : "approval");
      const facts = { ...quiet, activity: "waiting_for_you" as const, waitingFor, elapsed: "41s" };
      const words = waitingFor === "approval" ? "Needs your permission" : "Needs your answer";
      const dock = dockStatusFrom({ conversation: facts, offline: false, turnClock: "41s" });
      const readers = { closed: rest(dock), open: rest(dock, { opened: true }), state: conversationState(facts).text };
      for (const html of Object.values(readers)) {
        expect(html).toContain(words);
        expect(html).not.toContain("Working");
        expect(html).not.toContain('data-conversation-system-mark="spinner"');
      }
      expect(readers.open.match(/<span class="c2-rest-status[^>]*>/)?.[0]).not.toContain("aria-hidden");
    }
  });
});

describe("the options menu's workspace fact", () => {
  it("copies the path, and says Copied only when the clipboard took it", async () => {
    const written: string[] = [];
    expect(await copyText("/Users/k/panels", { writeText: async (text: string) => { written.push(text); } })).toBe(true);
    expect(written).toEqual(["/Users/k/panels"]);
    expect(await copyText("/x", { writeText: async () => { throw new Error("denied"); } })).toBe(false);
    expect(await copyText("/x", undefined)).toBe(false);
  });
});

describe("the open conversation's options in the page's ••• menu", () => {
  const actions = { stop: () => {}, startNew: () => {}, openHistory: () => {}, copyWorkspace: () => {} };
  const rows = (readOnly: boolean, stoppable: boolean, messagesWaitInTheQueue = false) => conversationMenuRows(
    { readOnly, stoppable, messagesWaitInTheQueue, hasHistory: true, workspaceFolder: "/srv/t/worktree" }, actions)
    .map(row => "run" in row && row.confirm ? `${row.label}: ${row.confirm}` : row.label);

  it("leads with Stop while a turn is open, says what New conversation ends, and changes nothing when read-only", () => {
    const ends = "New conversation: Confirm — this ends the current one";
    expect(rows(false, true)).toEqual(["Stop the turn", ends, "Earlier conversations…", "Copy workspace path"]);
    expect(rows(false, false, true)).toEqual([`${ends}. Queued messages will be discarded.`, "Earlier conversations…", "Copy workspace path"]);
    expect(rows(true, true)).toEqual(["Earlier conversations…", "Copy workspace path"]);
  });
});
