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

  expect(calls).toEqual(["sign out mac", "reload mac", "sign out vps", "read vps", "start vps", "read vps", "reload vps"]);
  expect(last!.finished).toBe(true);
  expect(last!.steps.map(step => [step.name, step.status, step.detail])).toEqual([
    ["Studio Mac", "failed", "Not signed out. The selected machine is unavailable."],
    ["VPS 1", "done", "Signed in as ana@vps."]
  ]);
});

/** A sheet on one machine whose answers come when the test gives them. `before` is the sign-in
 *  the machine already has, or an error when that read fails. */
function held(before: BackendSignIn | null | Error) {
  const cancels: string[] = [];
  let answerStart!: (value: { sign_in: BackendSignIn }) => void;
  const started = new Promise<{ sign_in: BackendSignIn }>(resolve => { answerStart = resolve; });
  let starts = 0;
  const ports: SheetPorts = {
    machine: () => ({
      start: () => { starts += 1; return started; },
      read: async () => {
        if (before instanceof Error) throw before;
        return { sign_in: before };
      },
      cancel: async (_key, sessionId) => { cancels.push(sessionId); return { sign_in: signIn("vps", { state: "ended" }) }; },
      submitReturnUrl: () => new Promise(() => {})
    }),
    signOut: async () => {},
    reloadCards: async () => {},
    setTimer: () => 0,
    clearTimer: () => {}
  };
  const sheet = new BackendSignInSheet("claude", "Claude Code", "sign_in", [{ machineId: "vps", name: "VPS 1" }], ports, () => {});
  void sheet.run();
  return { sheet, cancels, answerStart, starts: () => starts };
}

// Risk: Close before the start answers leaves a sign-in that nobody sees waiting on the server.
// The start can also return one that another device began, which is not this sheet's to cancel.
it("a start that answers after the sheet left is not cancelled when it can be another person's", async () => {
  for (const before of [signIn("vps"), new Error("The read did not arrive.")]) {
    const { sheet, cancels, answerStart, starts } = held(before);
    await expect.poll(starts).toBe(1);
    sheet.leave();
    answerStart({ sign_in: signIn("vps") });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(cancels).toEqual([]);
  }
});

// Risk: while the agent starts, the server names no sign-in and answers every start with the same
// one. The late cancel of a closed sheet then ends the sign-in that the next sheet shows. The
// switch also signed the machine out, so its card must be read again although the sheet left.
it("a sheet opened again waits for the closed one's start and its cancel, and keeps its own sign-in", async () => {
  const calls: string[] = [];
  let session: BackendSignIn | null = null;
  let ready!: () => void;
  const agentStarted = new Promise<void>(resolve => { ready = resolve; });
  let made = 0;
  const ports: SheetPorts = {
    machine: () => ({
      start: async () => {
        calls.push("start");
        await agentStarted;
        if (session?.state !== "pending") session = signIn("vps", { session_id: `s${++made}` });
        return { sign_in: session };
      },
      read: async () => ({ sign_in: session }),
      cancel: async (_key, id) => {
        calls.push(`cancel ${id}`);
        if (session?.session_id === id) session = { ...session, state: "ended" };
        return { sign_in: session! };
      },
      submitReturnUrl: async () => ({ sign_in: session! })
    }),
    signOut: async () => { calls.push("sign out"); },
    reloadCards: async () => { calls.push("reload"); },
    setTimer: () => 0,
    clearTimer: () => {}
  };
  const open = () => {
    const sheet = new BackendSignInSheet("claude", "Claude Code", "switch", [{ machineId: "vps", name: "VPS 1" }], ports, () => {});
    void sheet.run();
    return sheet;
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const closed = open();
  await settle();
  closed.leave();
  const shown = open();
  await settle();
  expect(calls).toEqual(["sign out", "start", "reload", "sign out"]);
  ready();
  await settle();
  expect(calls.slice(4)).toEqual(["cancel s1", "start"]);
  expect(shown.current().signIn.signIn).toMatchObject({ session_id: "s2", state: "pending" });
  expect(session).toMatchObject({ session_id: "s2", state: "pending" });
});

// Risk: the session refuses a cancel while a paste is on its way, so Close cancelled nothing.
it("leaving while a pasted code is on its way cancels the sign-in", async () => {
  const { sheet, cancels, answerStart } = held(null);
  answerStart({ sign_in: signIn("vps", { state: "awaiting_return_url", paste: "code" }) });
  await expect.poll(() => sheet.current().signIn.signIn?.state).toBe("awaiting_return_url");
  sheet.submit("the-code");
  sheet.leave();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cancels).toEqual(["session-vps"]);
});
