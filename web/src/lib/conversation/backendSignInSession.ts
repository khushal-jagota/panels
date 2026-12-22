/** One machine's sign-in inside the open sheet: starting, watching, submitting, cancelling, leaving.
 *
 * This is deliberately not in the component. All of it is ordering, and ordering in markup
 * is ordering nothing can test: a sheet that leaves a timer running after it is gone, or lets
 * a slow read overwrite a fresh result, looks exactly like one that works.
 *
 * Two rules it keeps.
 *
 * **Leaving stops everything the session does.** Clearing the one armed timer is not enough on
 * its own, because a read already in flight will come back and arm another. `leave` marks the
 * session left, and every asynchronous continuation checks that before it announces anything
 * or schedules anything. What becomes of the sign-in on the server is the sheet's to say.
 *
 * **A stale continuation can never overwrite a fresh result.** Reads are in flight while a
 * person presses things. Every one remembers which generation of this session's state it
 * began under, and one whose generation has moved on is dropped. Without that, a slow poll
 * answering after a cancel puts the cancelled sign-in back on screen.
 */

import { signInIsPending } from "./backendSignIn";
import type { BackendSignIn, ConversationBackendKey } from "./wire";

/** How long between asks while a sign-in is pending. */
export const SIGN_IN_POLL_MS = 2000;

/** Everything this reaches outside itself, so a test can hand over all of it. */
export type SignInPorts = {
  start(backendKey: ConversationBackendKey): Promise<{ sign_in: BackendSignIn }>;
  read(backendKey: ConversationBackendKey): Promise<{ sign_in: BackendSignIn | null }>;
  cancel(
    backendKey: ConversationBackendKey,
    sessionId: string
  ): Promise<{ sign_in: BackendSignIn }>;
  submitReturnUrl(
    backendKey: ConversationBackendKey,
    sessionId: string,
    returnUrl: string
  ): Promise<{ sign_in: BackendSignIn }>;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

/** What the sheet draws from. */
export type SignInPageState = {
  signIn: BackendSignIn | null;
  busy: boolean;
  error: string | null;
};

const AT_REST: SignInPageState = { signIn: null, busy: false, error: null };

function sentenceFor(problem: unknown): string {
  if (problem instanceof Error && problem.message) return problem.message;
  return "The request did not succeed.";
}

/**
 * The state a pending sign-in becomes when the server no longer has it.
 *
 * This is the restart case. The sheet was watching something pending, the server came back
 * without it, and the honest thing to say is that it ended — not to keep showing a code
 * nobody will honour, and not to claim it failed.
 */
function endedAfterItVanished(pending: BackendSignIn): BackendSignIn {
  return {
    ...pending,
    state: "ended",
    verification_url: null,
    user_code: null,
    detail: "The pending sign-in ended. Start another one if it is still necessary."
  };
}

export class BackendSignInSession {
  private readonly ports: SignInPorts;
  private readonly announce: (state: SignInPageState) => void;
  private state: SignInPageState = AT_REST;
  private timer: unknown = null;
  /** Bumped by anything that establishes a newer truth than a continuation in flight. */
  private generation = 0;
  private left = false;

  constructor(ports: SignInPorts, announce: (state: SignInPageState) => void) {
    this.ports = ports;
    this.announce = announce;
  }

  current(): SignInPageState {
    return this.state;
  }

  async start(backendKey: ConversationBackendKey): Promise<void> {
    if (this.state.busy) return;
    this.generation += 1;
    this.stopWatching();
    this.put({ busy: true, error: null });
    const began = this.generation;
    try {
      const answer = await this.ports.start(backendKey);
      if (!this.isCurrent(began)) return;
      this.generation += 1;
      this.put({ signIn: answer.sign_in, busy: false });
      if (signInIsPending(answer.sign_in)) this.watch(backendKey);
    } catch (problem) {
      if (!this.isCurrent(began)) return;
      this.generation += 1;
      this.put({ busy: false, error: sentenceFor(problem) });
    }
  }

  async cancel(backendKey: ConversationBackendKey): Promise<void> {
    const pending = this.state.signIn;
    if (pending === null || this.state.busy) return;
    this.generation += 1;
    this.stopWatching();
    this.put({ busy: true, error: null });
    const began = this.generation;
    try {
      const answer = await this.ports.cancel(backendKey, pending.session_id);
      if (!this.isCurrent(began)) return;
      this.generation += 1;
      this.put({ signIn: answer.sign_in, busy: false });
    } catch (problem) {
      if (!this.isCurrent(began)) return;
      // A refused cancel means this sign-in is not the one in force, so what the server
      // has is the answer rather than what the sheet was holding.
      this.generation += 1;
      this.put({ busy: false, error: sentenceFor(problem) });
      await this.readAgain(backendKey);
    }
  }

  /** Shows the sign-in the server has, and watches it. A reading that did not arrive is not
   *  news: the sheet shows what it had, and goes on asking if that is still pending. */
  private async readAgain(backendKey: ConversationBackendKey): Promise<void> {
    const began = this.generation;
    const answer = await this.ports.read(backendKey).catch(() => null);
    if (!this.isCurrent(began)) return;
    if (answer !== null) this.put({ signIn: answer.sign_in });
    this.watch(backendKey);
  }

  /** Hand the waiting sign-in the address the browser ended on.
   *
   * It goes to the sign-in the sheet shows, which the server checks is the one in force.
   * A refusal keeps what the sheet shows, says why, and goes on watching.
   */
  async submitReturnUrl(backendKey: ConversationBackendKey, returnUrl: string): Promise<void> {
    const waiting = this.state.signIn;
    if (waiting === null || waiting.state !== "awaiting_return_url" || this.state.busy) return;
    this.generation += 1;
    this.stopWatching();
    this.put({ busy: true, error: null });
    const began = this.generation;
    try {
      const answer = await this.ports.submitReturnUrl(backendKey, waiting.session_id, returnUrl);
      if (!this.isCurrent(began)) return;
      this.generation += 1;
      this.put({ signIn: answer.sign_in, busy: false });
    } catch (problem) {
      if (!this.isCurrent(began)) return;
      this.generation += 1;
      this.put({ busy: false, error: sentenceFor(problem) });
    }
    this.watch(backendKey);
  }

  /** The sheet is done with this session. Stop everything it does.
   *
   * Marking it left is the part that matters. Clearing the armed timer alone would leave a
   * read already in flight free to come back and arm another, so it would keep polling for as
   * long as the process lived.
   */
  leave(): void {
    this.left = true;
    this.generation += 1;
    this.stopWatching();
  }

  /** Whether a continuation that began at this generation may still act. */
  private isCurrent(began: number): boolean {
    return !this.left && began === this.generation;
  }

  private watch(backendKey: ConversationBackendKey): void {
    this.stopWatching();
    if (this.left) return;
    if (!signInIsPending(this.state.signIn)) return;
    const began = this.generation;
    this.timer = this.ports.setTimer(() => {
      void this.tick(backendKey, began);
    }, SIGN_IN_POLL_MS);
  }

  private async tick(backendKey: ConversationBackendKey, began: number): Promise<void> {
    if (!this.isCurrent(began)) return;
    const watched = this.state.signIn;
    let answer: { sign_in: BackendSignIn | null };
    try {
      answer = await this.ports.read(backendKey);
    } catch {
      // Keep watching rather than inventing an outcome from a failed read.
      if (this.isCurrent(began)) this.watch(backendKey);
      return;
    }
    if (!this.isCurrent(began)) return;
    if (answer.sign_in === null) {
      // The server has no sign-in where the sheet was watching one. That is a restart.
      this.put({ signIn: watched === null ? null : endedAfterItVanished(watched) });
      return;
    }
    this.put({ signIn: answer.sign_in });
    this.watch(backendKey);
  }

  private stopWatching(): void {
    if (this.timer === null) return;
    this.ports.clearTimer(this.timer);
    this.timer = null;
  }

  private put(change: Partial<SignInPageState>): void {
    this.state = { ...this.state, ...change };
    this.announce(this.state);
  }
}
