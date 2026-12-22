/** One sign-in, sign-out or account switch for one backend, run on each chosen machine in turn.
 *
 * A login never travels between machines: each machine signs in with its own. So the sheet
 * walks the machines one after another. A sign-out needs nobody and runs by itself. A sign-in
 * waits on this machine's own sign-in session — its link, its code, its paste — and moves on
 * once that settles, whichever way. A switch is a sign-out and then a sign-in on each machine.
 *
 * A machine that fails does not stop the others. Its step keeps the reason, and the person can
 * run the sheet again for that machine alone.
 */

import { installAgent } from "./agentInstall";
import { signInIsPending, signInOutcome } from "./backendSignIn";
import { BackendSignInSession, type SignInPageState, type SignInPorts } from "./backendSignInSession";
import {
  cancelBackendSignIn,
  installBackend,
  readBackendSignIn,
  signOutBackend,
  startBackendSignIn,
  submitBackendSignInReturnUrl,
  ConversationWireError,
  type BackendSignIn,
  type ConversationBackendKey
} from "./wire";

export type SheetAction = "sign_in" | "sign_out" | "switch";
/** `install`: the machine has no such agent, so its sign-in starts with an install. */
export type SheetMachine = { machineId: string; name: string; install?: boolean };
export type StepStatus = "queued" | "installing" | "signing_out" | "signing_in" | "done" | "failed";
/** `installFailed`: the machine still has no such agent, so the person can try it again. */
export type SheetStep = SheetMachine & { status: StepStatus; detail: string | null; installFailed?: boolean };
export type SheetState = {
  steps: SheetStep[];
  /** The step whose sign-in the sheet shows, or null. */
  current: number | null;
  signIn: SignInPageState;
  finished: boolean;
};

export type SheetPorts = {
  /** The sign-in requests of one machine. */
  machine(machineId: string): Pick<SignInPorts, "start" | "read" | "cancel" | "submitReturnUrl">;
  signOut(backendKey: ConversationBackendKey, machineId: string): Promise<unknown>;
  /** Installs the agent. Rejects with what to do next. Stops waiting once `left` is true. */
  install(backendKey: ConversationBackendKey, machineId: string, left: () => boolean): Promise<void>;
  /** Re-read one machine's cards, because its login changed. */
  reloadCards(machineId: string): Promise<void>;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

/** The sheet's requests, addressed to each machine. `reloadCards` re-reads a machine after its
 *  login changed, for whatever shows that machine's cards. */
export function createSheetPorts(reloadCards: (machineId: string) => Promise<void>): SheetPorts {
  return {
    machine: id => ({
      start: key => startBackendSignIn(key, id),
      read: key => readBackendSignIn(key, id),
      cancel: (key, sessionId) => cancelBackendSignIn(key, sessionId, id),
      submitReturnUrl: (key, sessionId, text) => submitBackendSignInReturnUrl(key, sessionId, text, id)
    }),
    signOut: (key, id) => signOutBackend(key, id),
    install: (key, id, left) => {
      const installId = crypto.randomUUID();
      return installAgent(() => installBackend(key, id, installId), left);
    },
    reloadCards,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
  };
}

const AT_REST: SignInPageState = { signIn: null, busy: false, error: null };

function sentenceFor(problem: unknown): string {
  return problem instanceof Error && problem.message ? problem.message : "The request did not succeed.";
}

/** Whether a sign-in page state has settled after a start: an outcome, or a refused start. */
function settled(state: SignInPageState): boolean {
  if (state.busy || signInIsPending(state.signIn)) return false;
  return state.signIn !== null || state.error !== null;
}

/** The last start or unseen cancel under way for each machine and agent. A sheet that left can
 *  still have one, so this outlives the sheets. */
const underWay = new Map<string, Promise<unknown>>();

/** Runs `work` once the one before it for the same machine and agent has settled. */
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const turn = (underWay.get(key) ?? Promise.resolve()).then(work);
  const settled = turn.catch(() => {});
  underWay.set(key, settled);
  void settled.then(() => { if (underWay.get(key) === settled) underWay.delete(key); });
  return turn;
}

/** How long to wait before each new try at a cancel that was lost, or at a read after a start
 *  that failed here. Together they outlast the 60 s an agent has to show its sign-in link. */
const TRY_AGAIN_MS = [2_000, 10_000, 20_000, 30_000];

/** The clock ends every new try as well, because a locked phone or a sleeping laptop holds the
 *  timers. The person can sign in on another device in that time, and that one is not ours. */
const TRY_AGAIN_LIMIT_MS = 70_000;
/** A start that was held in this way itself is lost long after the machine finished with it: the
 *  home waits 60 s for the machine, and the agent has 60 s for its link. */
const START_CAN_RUN_MS = 130_000;

/** What this page left on a machine for an agent, for `tryAgain` to cancel. A start that answers
 *  ends it: the sheet that asked for the start shows that sign-in, which must not be cancelled. */
type LeftBehind = {
  /** Sign-ins to cancel, each with the time after which it is let go. */
  sessions: Map<string, number>;
  /** A start that got no answer can still begin a sign-in, other than the one seen before it. */
  search: { before: string | null; until: number } | null;
};
const leftBehind = new Map<string, LeftBehind>();

/** The sign-ins that this page is known to have started, by session id. */
const startedHere = new Set<string>();

/** Whether the server refused, so the machine did not take the request on. A home that got no
 *  answer from the machine (504), or a request with no answer at all, says nothing about it. */
function isRefusal(problem: unknown): boolean {
  return problem instanceof ConversationWireError && problem.status !== 0 && problem.status !== 504;
}

export class BackendSignInSheet {
  private readonly backendKey: ConversationBackendKey;
  private readonly label: string;
  private readonly action: SheetAction;
  private readonly ports: SheetPorts;
  private readonly announce: (state: SheetState) => void;
  private state: SheetState;
  private session: BackendSignInSession | null = null;
  private left = false;
  private pageGone = false;
  private pageClosed = false;

  constructor(
    backendKey: ConversationBackendKey,
    label: string,
    action: SheetAction,
    machines: readonly SheetMachine[],
    ports: SheetPorts,
    announce: (state: SheetState) => void
  ) {
    this.backendKey = backendKey;
    this.label = label;
    this.action = action;
    this.ports = ports;
    this.announce = announce;
    this.state = {
      steps: machines.map(machine => ({ ...machine, status: "queued", detail: null })),
      current: null,
      signIn: AT_REST,
      finished: false
    };
  }

  current(): SheetState {
    return this.state;
  }

  /** Runs every step in order. Resolves when the last machine has settled or the sheet left. */
  async run(): Promise<void> {
    for (let index = 0; index < this.state.steps.length; index += 1) {
      if (this.left) return;
      await this.runStep(index);
    }
    this.put({ current: null, signIn: AT_REST, finished: true });
  }

  cancelSignIn(): void {
    void this.session?.cancel(this.backendKey);
  }

  submit(text: string): void {
    void this.session?.submitReturnUrl(this.backendKey, text);
  }

  /** The sheet is gone. A sign-in still in progress is cancelled: nothing else shows it.
   *  `pageGone` says that the page with the cards went too, so no card is read again. */
  leave(pageGone = false): void {
    this.left = true;
    this.pageGone = pageGone;
    const step = this.state.current === null ? undefined : this.state.steps[this.state.current];
    const signIn = this.state.signIn.signIn;
    // Sent past the session, which refuses a cancel while a paste is on its way.
    if (step && signIn !== null && signInIsPending(signIn))
      void inTurn(this.turnKey(step.machineId), () => this.cancelUnseen(step.machineId, signIn.session_id));
    this.session?.leave();
    // A switch or an install changed this machine before its sign-in, so its card is out of date.
    if (step && (this.action === "switch" || step.install)) void this.reload(step.machineId);
    // An install goes on without the sheet. What shows the machine's cards can show it from here.
    const installing = this.state.steps.find(item => item.status === "installing");
    if (installing) void this.reload(installing.machineId);
  }

  /** The page itself goes away: a reload, a closed tab or a closed window. There is no later
   *  moment, so this sends the cancel at once and never again. It ends only a sign-in that this
   *  page started: another device can still show one that this page joined. */
  pageCloses(): void {
    if (this.pageClosed) return;
    this.pageClosed = true;
    const step = this.state.current === null ? undefined : this.state.steps[this.state.current];
    const signIn = this.state.signIn.signIn;
    if (step && signIn !== null && signInIsPending(signIn) && startedHere.has(signIn.session_id))
      void this.ports.machine(step.machineId).cancel(this.backendKey, signIn.session_id).catch(() => {});
  }

  /** Cancels a sign-in that no sheet shows, and tries again when the cancel is lost. The server
   *  ends a sign-in by itself in time if no cancel arrives. Runs in turn. */
  private async cancelUnseen(machineId: string, sessionId: string): Promise<void> {
    const until = Date.now() + TRY_AGAIN_LIMIT_MS;
    if (await this.cancelAnswered(machineId, sessionId)) return;
    const { sessions, search } = this.leftOn(machineId);
    this.tryAgain(machineId, { sessions: sessions.set(sessionId, until), search });
  }

  private cancelAnswered(machineId: string, sessionId: string): Promise<boolean> {
    return this.ports.machine(machineId).cancel(this.backendKey, sessionId).then(
      () => true,
      // A sign-in that is no longer in force needs no cancel. An unavailable machine does.
      problem => problem instanceof ConversationWireError && problem.status >= 400 && problem.status < 500
    );
  }

  private leftOn(machineId: string): LeftBehind {
    return leftBehind.get(this.turnKey(machineId)) ?? { sessions: new Map(), search: null };
  }

  /** Goes on, in turn and after each wait, until nothing is left behind or a start answers. */
  private tryAgain(machineId: string, left: LeftBehind): void {
    const key = this.turnKey(machineId);
    leftBehind.set(key, left);
    const wait = (index: number): void => {
      if (index === TRY_AGAIN_MS.length) return void leftBehind.delete(key);
      this.ports.setTimer(() => void inTurn(key, async () => {
        if (leftBehind.get(key) !== left) return;
        await this.cancelLeft(machineId, left);
        if (left.search === null && left.sessions.size === 0) leftBehind.delete(key);
        else wait(index + 1);
      }), TRY_AGAIN_MS[index]!);
    };
    wait(0);
  }

  private async cancelLeft(machineId: string, left: LeftBehind): Promise<void> {
    if (left.search !== null && Date.now() <= left.search.until) {
      const answer = await this.ports.machine(machineId).read(this.backendKey).catch(() => null);
      this.noteFound(left, answer?.sign_in ?? null);
    }
    if (left.search !== null && Date.now() > left.search.until) left.search = null;
    for (const [sessionId, until] of [...left.sessions])
      if (Date.now() > until || await this.cancelAnswered(machineId, sessionId)) left.sessions.delete(sessionId);
  }

  /** A sign-in that was not there before a lost start is the one that it began. */
  private noteFound(left: LeftBehind, found: BackendSignIn | null): void {
    if (left.search === null || found === null) return;
    const { before, until } = left.search;
    if (found.session_id === before || Date.now() > until) return;
    left.search = null;
    if (signInIsPending(found)) left.sessions.set(found.session_id, until);
  }

  private turnKey(machineId: string): string {
    return JSON.stringify([machineId, this.backendKey]);
  }

  /** Starts one machine's sign-in, and cancels it if the sheet left before the answer.
   *
   * The server answers a start with the sign-in already in progress, if there is one, and does
   * not say so. Another person can own that one. So this reads what is there first, and a late
   * answer cancels only a sign-in that is known to be new. While the agent starts, the server
   * names no sign-in yet, so this runs in turn: two starts at once would share one sign-in, and
   * the late cancel of the first would end the second. */
  private async startOn(machineId: string): Promise<{ sign_in: BackendSignIn }> {
    const machine = this.ports.machine(machineId);
    const before = await machine.read(this.backendKey).catch(() => null);
    const left = this.leftOn(machineId);
    this.noteFound(left, before?.sign_in ?? null);
    for (const [sessionId, until] of left.sessions) if (Date.now() > until) left.sessions.delete(sessionId);
    if (this.left) throw new Error("The sheet left before the sign-in started.");
    const sent = Date.now();
    let answer: { sign_in: BackendSignIn };
    try {
      answer = await machine.start(this.backendKey);
    } catch (problem) {
      if (before !== null && !isRefusal(problem)) {
        const until = Math.min(Date.now() + TRY_AGAIN_LIMIT_MS, sent + START_CAN_RUN_MS);
        // What an earlier lost start or cancel left stays on the list, with this start's time.
        const sessions = new Map([...left.sessions.keys()].map(sessionId => [sessionId, until]));
        this.tryAgain(machineId, { sessions, search: { before: before.sign_in?.session_id ?? null, until } });
      }
      throw problem;
    }
    const { session_id: sessionId } = answer.sign_in;
    const isOurs = left.sessions.has(sessionId) || before !== null && before.sign_in?.session_id !== sessionId;
    if (isOurs) startedHere.add(sessionId);
    if (!this.left) leftBehind.delete(this.turnKey(machineId));
    else if (isOurs && signInIsPending(answer.sign_in)) await this.cancelUnseen(machineId, sessionId);
    return answer;
  }

  private async runStep(index: number): Promise<void> {
    const step = this.state.steps[index]!;
    if (this.action === "sign_in" && step.install) {
      this.putStep(index, { status: "installing", detail: null });
      try {
        await this.ports.install(this.backendKey, step.machineId, () => this.left);
      } catch (problem) {
        this.putStep(index, { status: "failed", installFailed: true, detail: `Not installed. ${sentenceFor(problem)}` });
        await this.reload(step.machineId);
        return;
      }
    }
    if (this.action !== "sign_in") {
      this.putStep(index, { status: "signing_out", detail: null });
      try {
        await this.ports.signOut(this.backendKey, step.machineId);
      } catch (problem) {
        this.putStep(index, { status: "failed", detail: `Not signed out. ${sentenceFor(problem)}` });
        await this.reload(step.machineId);
        return;
      }
      if (this.action === "sign_out") {
        this.putStep(index, { status: "done", detail: "Signed out." });
        await this.reload(step.machineId);
        return;
      }
    }
    if (this.left) return this.reload(step.machineId);
    this.putStep(index, { status: "signing_in", detail: null });
    this.put({ current: index, signIn: AT_REST });
    const outcome = await this.signIn(step.machineId);
    if (this.left) return;
    this.put({ current: null, signIn: AT_REST });
    this.putStep(index, outcome);
    await this.reload(step.machineId);
  }

  /** One machine's sign-in, from start until it settles. */
  private signIn(machineId: string): Promise<Pick<SheetStep, "status" | "detail">> {
    return new Promise(resolve => {
      let started = false;
      const session = new BackendSignInSession({
        ...this.ports.machine(machineId),
        start: () => inTurn(this.turnKey(machineId), () => this.startOn(machineId)),
        setTimer: (run, ms) => this.ports.setTimer(run, ms),
        clearTimer: handle => this.ports.clearTimer(handle)
      }, next => {
        if (this.left) return;
        this.put({ signIn: next });
        if (!started || !settled(next)) return;
        started = false;
        this.session = null;
        session.leave();
        const signIn = next.signIn;
        if (signIn === null) resolve({ status: "failed", detail: next.error });
        else resolve({
          status: signIn.state === "confirmed" ? "done" : "failed",
          detail: signInOutcome(signIn, this.label)
        });
      });
      this.session = session;
      started = true;
      void session.start(this.backendKey);
    });
  }

  private async reload(machineId: string): Promise<void> {
    if (this.pageGone) return;
    try {
      await this.ports.reloadCards(machineId);
    } catch {
      // The row keeps its last reading. The step already says what happened.
    }
  }

  private putStep(index: number, change: Partial<SheetStep>): void {
    const steps = this.state.steps.slice();
    steps[index] = { ...steps[index]!, ...change };
    this.put({ steps });
  }

  /** A sheet that has left announces nothing, so a late answer cannot draw over the next sheet. */
  private put(change: Partial<SheetState>): void {
    if (this.left) return;
    this.state = { ...this.state, ...change };
    this.announce(this.state);
  }
}
