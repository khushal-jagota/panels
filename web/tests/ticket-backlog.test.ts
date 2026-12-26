import { describe, expect, it, vi } from "vitest";
import { staffWorking } from "../src/lib/crew/words";
import { ticketMenuGroups } from "../src/lib/pageHeader/logic/ticketMenu";
import { archivedText, machineStatus, managerDeleteWarning } from "../src/lib/settings/statusText";
import { recheckWorkerCleanup, workerCleanupMessage } from "../src/lib/workerCleanup";

const labels = (terminal: boolean, backlogged: boolean): string[][] => ticketMenuGroups(
  { terminal, backlogged, busy: false, machineName: "VPS 1", startingBranch: null, withoutMemory: false },
  { setBacklogged: () => {}, moveMachine: () => {}, saveStartingBranch: () => {}, setWithoutMemory: () => {}, recheckCleanup: () => {}, deleteTicket: () => {} }
).map(group => group.map(entry => entry.value === undefined ? entry.label : `${entry.label} (${entry.value})`));

describe("the Ticket's menu", () => {
  it("offers deferral or resume with the move, the branch and the cleanup check", () => {
    expect(labels(false, false)).toEqual([
      ["Save for later", "Move machine… (VPS 1)", "Use the memory (On)", "Starting branch (Project default)"],
      ["Recheck cleanup"], ["Delete task…"]
    ]);
    expect(labels(false, true)[0][0]).toBe("Resume");
    expect([staffWorking(0), staffWorking(1), staffWorking(2)]).toEqual([
      "No staff working", "1 staff working", "2 staff working"
    ]);
    const away = { machine_id: "m1", name: "Mac", icon: "laptop" as const, color: "jade" as const, is_home: false, available: false, running_workers: 1, joined: true, waiting_tickets: 1 };
    expect(machineStatus(away).rest).toBe("1 task running, 1 task waits");
    expect(machineStatus({ ...away, waiting_tickets: 2 }).rest).toBe("1 task running, 2 tasks waiting");
    expect(archivedText(1700000000, 1, new Date(1700000000 * 1000))).toContain("1 done task");
    expect(archivedText(1700000000, 2, new Date(1700000000 * 1000))).toContain("2 done tasks");
    expect(managerDeleteWarning(0, 1)).toBe("This deletes the task. Its files and any unpushed work are gone for good.");
    expect(managerDeleteWarning(1, 0)).toBe("This stops and deletes the task. Its files and any unpushed work are gone for good.");
    expect(managerDeleteWarning(0, 2)).toBe("This deletes the tasks. Their files and any unpushed work are gone for good.");
    expect(managerDeleteWarning(2, 1)).toBe("This stops and deletes the tasks. Their files and any unpushed work are gone for good.");
  });

  it("keeps only what a done or cancelled Ticket can still do, and its starting branch", () => {
    expect(labels(true, true)).toEqual([["Starting branch (Project default)"], ["Recheck cleanup"], ["Delete task…"]]);
  });
});

it("rechecks exact cleanup and preserves an unproven result without a start request", async () => {
  const requests: Array<{ url: string; method: string }> = [];
  vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
    requests.push({ url: input, method: String(options.method) });
    return new Response(JSON.stringify({ complete: false, reason: "Recorded tool remains" }), { status: 200 });
  });
  try {
    const result = await recheckWorkerCleanup("ended ticket");
    expect(requests).toEqual([{ url: "/api/tickets/ended%20ticket/recheck-worker-cleanup", method: "POST" }]);
    expect(workerCleanupMessage(result)).toBe("Cleanup not proven. Recorded tool remains");
  } finally { vi.unstubAllGlobals(); }
});
