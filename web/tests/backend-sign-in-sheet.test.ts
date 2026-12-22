/** One sheet across machines: the order of sign-out and sign-in, and that one machine's failure
 * leaves the others to run. A sheet that signs in on the wrong machine, skips the sign-out of a
 * switch, or stops at the first away machine looks the same on screen as one that works.
 *
 * The ports are fakes. Timers run by hand, so nothing waits on real time.
 */

import { expect, it } from "vitest";

import { BackendSignInSheet, type SheetPorts, type SheetState } from "../src/lib/conversation/backendSignInSheet";
import type { BackendSignIn } from "../src/lib/conversation/wire";

function signIn(machineId: string, overrides: Partial<BackendSignIn> = {}): BackendSignIn {
  return {
    session_id: `session-${machineId}`,
    state: "pending",
    verification_url: "https://auth.example.test/device",
    user_code: "ABCD-1234",
    started_at: "2026-12-21T00:00:00+00:00",
    deadline_at: "2026-12-21T00:15:00+00:00",
    detail: null,
    account_label: null,
    paste: null,
    ...overrides
  };
}

function bench(refuseSignOut: ReadonlySet<string>) {
  const calls: string[] = [];
  const timers: Array<() => void> = [];
  /** Each machine's sign-in confirms on its first read after start. */
  const ports: SheetPorts = {
    machine: id => ({
      start: async () => {
        calls.push(`start ${id}`);
        return { sign_in: signIn(id) };
      },
      read: async () => {
        calls.push(`read ${id}`);
        return { sign_in: signIn(id, { state: "confirmed", user_code: null, account_label: `ana@${id}` }) };
      },
      cancel: async () => ({ sign_in: signIn(id, { state: "ended" }) }),
      submitReturnUrl: async () => ({ sign_in: signIn(id) })
    }),
    signOut: async (_key, id) => {
      calls.push(`sign out ${id}`);
      if (refuseSignOut.has(id)) throw new Error("The selected machine is unavailable.");
    },
    reloadCards: async id => {
      calls.push(`reload ${id}`);
    },
    setTimer: run => {
      timers.push(run);
      return timers.length;
    },
    clearTimer: () => {}
  };
  return { calls, timers, ports };
}

// Risk: a switch signs in before it signs out, signs in on a machine whose sign-out failed, or
// stops the run at that machine instead of going on to the next one.
it("a switch signs out then in on each machine in turn, and a failed machine does not stop the next", async () => {
  const { calls, timers, ports } = bench(new Set(["mac"]));
  let last: SheetState | null = null;
  const sheet = new BackendSignInSheet("claude", "Claude Code", "switch",
    [{ machineId: "mac", name: "Studio Mac" }, { machineId: "vps", name: "VPS 1" }], ports, state => { last = state; });
  const running = sheet.run();
  await expect.poll(() => timers.length).toBe(1);
  expect(last!.current).toBe(1);
  expect(last!.signIn.signIn?.user_code).toBe("ABCD-1234");
  timers.shift()!();
  await running;

  expect(calls).toEqual(["sign out mac", "reload mac", "sign out vps", "start vps", "read vps", "reload vps"]);
  expect(last!.finished).toBe(true);
  expect(last!.steps.map(step => [step.name, step.status, step.detail])).toEqual([
    ["Studio Mac", "failed", "Not signed out. The selected machine is unavailable."],
    ["VPS 1", "done", "Signed in as ana@vps."]
  ]);
});
