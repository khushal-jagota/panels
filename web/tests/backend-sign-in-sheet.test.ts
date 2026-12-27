/** One sheet across machines: the order of sign-out and sign-in, and that one machine's failure
 * leaves the others to run. A sheet that signs in on the wrong machine, skips the sign-out of a
 * switch, or stops at the first away machine looks the same on screen as one that works.
 *
 * The ports are fakes. Timers run by hand, so nothing waits on real time.
 */

import { expect, it, vi } from "vitest";

import { BackendSignInSheet, type SheetPorts, type SheetState } from "../src/lib/conversation/backendSignInSheet";
import { installAgent } from "../src/lib/conversation/agentInstall";
import { installBackend, ConversationWireError, type BackendSignIn } from "../src/lib/conversation/wire";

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
  const ports: SheetPorts = {
    accountId: undefined,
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
    install: async (_key, id) => {
      calls.push(`install ${id}`);
      if (id === "mac") throw new Error("Install git on this machine, then try again.");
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
    accountId: undefined,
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
    install: async () => {},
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
    accountId: undefined,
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
    install: async () => {},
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

// Risk: a page that closes ends a sign-in that another device started and still shows. Close
// ends it, as it always did.
it("a start shows the sign-in already running, and only Close cancels it, not the page going away", async () => {
  const theirs = signIn("vps", { session_id: "theirs" });
  const { sheet, cancels, answerStart } = held(theirs);
  answerStart({ sign_in: theirs });
  await expect.poll(() => sheet.current().signIn.signIn?.session_id).toBe("theirs");
  sheet.pageCloses();
  expect(cancels).toEqual([]);
  sheet.leave();
  await expect.poll(() => cancels).toEqual(["theirs"]);
});

/** One machine whose answers a test changes as it goes. `runTimer` fires the next armed timer. */
function flaky(accountId?: string) {
  const bench = {
    server: null as BackendSignIn | null,
    cancels: [] as string[],
    timers: [] as Array<() => void>,
    start: async (): Promise<{ sign_in: BackendSignIn }> => ({ sign_in: bench.server! }),
    cancelProblem: null as Error | null,
    open: () => {
      const sheet = new BackendSignInSheet("claude", "Claude Code", "sign_in", [{ machineId: "flaky", name: "VPS 1" }], ports, () => {});
      void sheet.run();
      return sheet;
    },
    settle: () => new Promise(resolve => setTimeout(resolve, 0)),
    runTimer: async () => { bench.timers.shift()!(); await bench.settle(); }
  };
  const ports: SheetPorts = {
    accountId,
    machine: () => ({
      start: () => bench.start(),
      read: async () => ({ sign_in: bench.server }),
      cancel: async (_key, id) => {
        bench.cancels.push(id);
        if (bench.cancelProblem) throw bench.cancelProblem;
        return { sign_in: signIn("flaky", { state: "ended" }) };
      },
      submitReturnUrl: () => new Promise(() => {})
    }),
    signOut: async () => {},
    install: async () => {},
    reloadCards: async () => {},
    setTimer: run => { bench.timers.push(run); return run; },
    clearTimer: handle => { bench.timers = bench.timers.filter(run => run !== handle); }
  };
  return bench;
}
const lost = () => new ConversationWireError("The server could not be reached.", 0);

// Risk: a cancel lost on a bad connection leaves the sign-in waiting for 15 minutes. A new try
// must also never end the sign-in that a sheet opened since then shows.
it("a lost cancel is sent again until it is answered, but not once a newer sheet shows that sign-in", async () => {
  const bench = flaky();
  bench.start = async () => ({ sign_in: bench.server = signIn("flaky", { session_id: "one" }) });
  bench.cancelProblem = lost();
  const closed = bench.open();
  await bench.settle();
  closed.leave();
  await bench.settle();
  await bench.runTimer();
  expect(bench.cancels).toEqual(["one", "one"]);
  bench.cancelProblem = new ConversationWireError("That sign-in is no longer in force.", 409);
  await bench.runTimer();
  expect(bench.cancels).toHaveLength(3);
  expect(bench.timers).toEqual([]);

  bench.cancelProblem = lost();
  const closedAgain = bench.open();
  await bench.settle();
  closedAgain.leave();
  await bench.settle();
  // A sheet of another account on this machine leaves the lost cancel alone.
  const work = flaky("acc_work");
  work.start = async () => ({ sign_in: work.server = signIn("flaky", { session_id: "two" }) });
  work.open();
  await work.settle();
  await bench.runTimer();
  expect(bench.cancels).toHaveLength(5);
  expect(work.cancels).toEqual([]);
  const [tryAgain] = bench.timers.splice(0);
  bench.open();
  await bench.settle();
  tryAgain!();
  await bench.settle();
  expect(bench.cancels).toHaveLength(5);
});

// Risk: the home stops waiting at 60 s while the agent still starts. The sheet says "failed",
// and the sign-in then waits on the machine unseen. A refusal started nothing, so a sign-in that
// appears after one belongs to another device. So does one that appears while a locked phone
// holds the timers: the person signed in elsewhere.
it("a start that got no answer cancels the sign-in it began, and never one that another device began", async () => {
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const noAnswer = new ConversationWireError("The selected machine did not answer.", 504);
  const refused = new ConversationWireError("Claude Code did not offer a sign-in link in time.", 503);
  for (const [problem, asleep, cancelled] of [[noAnswer, 0, ["late"]], [refused, 0, []], [noAnswer, 71_000, []]] as const) {
    const bench = flaky();
    bench.server = signIn("flaky", { session_id: "earlier", state: "ended" });
    bench.start = async () => { throw problem; };
    const sheet = bench.open();
    await bench.settle();
    expect(sheet.current().steps[0]).toMatchObject({ status: "failed", detail: problem.message });
    if (problem === noAnswer) await bench.runTimer();
    expect(bench.cancels).toEqual([]);
    bench.server = signIn("flaky", { session_id: "late" });
    now += asleep;
    while (bench.timers.length) await bench.runTimer();
    expect(bench.cancels).toEqual(cancelled);
  }

  // The first lost start began "late". A second one, lost too, must not take it for another's.
  const bench = flaky();
  bench.start = async () => { throw noAnswer; };
  bench.open();
  await bench.settle();
  bench.server = signIn("flaky", { session_id: "late" });
  bench.open();
  await bench.settle();
  while (bench.timers.length) await bench.runTimer();
  expect(bench.cancels).toEqual(["late"]);
  clock.mockRestore();
});

// Risk: the sign-in starts before the agent is there, or a machine whose install failed gets a
// sign-in that cannot work and hides the reason. Or the person closes the sheet at the sign-in, and
// the row still says "Not installed".
it("a machine without the agent gets it first, then the sign-in, and a failed install says why", async () => {
  const { calls, timers, ports } = bench(new Set());
  const seen: string[] = [];
  let last: SheetState | null = null;
  const sheet = new BackendSignInSheet("claude", "Claude Code", "sign_in",
    [{ machineId: "mac", name: "Studio Mac", install: true }, { machineId: "vps", name: "VPS 1", install: true }], ports,
    state => { last = state; seen.push(state.steps.map(step => step.status).join(" ")); });
  const running = sheet.run();
  await expect.poll(() => timers.length).toBe(1);
  timers.shift()!();
  await running;
  expect(calls).toEqual(["install mac", "reload mac", "install vps", "read vps", "start vps", "read vps", "reload vps"]);
  expect(last!.steps[0]!.detail).toBe("Not installed. Install git on this machine, then try again.");
  expect([...new Set(seen)]).toEqual(["installing queued", "failed queued", "failed installing", "failed signing_in", "failed done"]);

  calls.length = 0;
  const closed = new BackendSignInSheet("claude", "Claude Code", "sign_in",
    [{ machineId: "vps", name: "VPS 1", install: true }], ports, () => {});
  void closed.run();
  await expect.poll(() => timers.length).toBe(1);
  closed.leave();
  expect(calls).toEqual(["install vps", "read vps", "start vps", "reload vps"]);
});

// Risk: a phone locks or the home restarts while an agent installs. The page says "Not installed"
// about an install that goes on, takes an old failure for a new one, or starts a second install.
it("an install outlives every lost answer, is one install however often it is asked for, and ends on a definite no", async () => {
  const queued = { outcome: "queued", update_id: "u1", workers: 0, detail: "Installing…", output_tail: "" };
  const json = (body: unknown, status = 200) => () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const lost = (status: number) => json({ detail: "x" }, status);
  const dead = () => { throw new TypeError("Failed to fetch"); };
  let clock = 0;
  const time = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const script = async (answers: (() => Response)[], turn = 3000) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(`${init?.method} ${new URL(String(input), "http://home.test").pathname.split("/").slice(4).join("/")} ${String(init?.body)}`);
      return answers.length > 0 ? answers.shift()!() : dead();
    });
    const outcome = await installAgent(() => installBackend("claude", "vps", "i1"), () => false, async () => { clock += turn; })
      .then(() => "installed", (problem: Error) => problem.message);
    vi.unstubAllGlobals();
    return { asked, outcome };
  };
  const done = json({ ...queued, outcome: "succeeded" });
  const held = await script([dead, lost(500), lost(502), json(queued), lost(503), lost(504), json(queued), lost(500), done]);
  expect(held.outcome).toBe("installed");
  expect(new Set(held.asked)).toEqual(new Set(['POST claude/install {"install_id":"i1"}']));
  expect((await script([dead, json({ ...queued, outcome: "failed", detail: "The disk is full." })])).outcome).toBe("The disk is full.");
  for (const status of [503, 422]) {
    const refused = await script([lost(status), done]);
    expect([refused.outcome, refused.asked.length]).toEqual(["x", 1]);
  }
  // Ten minutes of time, not a number of questions. A page that slept for a day counts one turn.
  expect((await script([])).asked).toHaveLength(200);
  expect((await script([], 100_000)).asked).toHaveLength(6);
  expect((await script([dead, dead, done], 86_400_000)).outcome).toBe("installed");
  time.mockRestore();
});
