/**
 * The order of the calls of each login. Some services end the old login at once when it is renewed,
 * so a renewal waits for the running calls and new calls wait for the renewal. The turns of a login
 * are in the process that sends its calls, because a call can go on after its caller stopped waiting.
 */
/** With the 30 seconds of a token request, a waiting call still has a minute of its own. */
const WAIT_FOR_CALLS_MILLISECONDS = 30_000;

export class LoginTurns {
  private readonly calls = new Map<string, Set<Promise<unknown>>>();
  private readonly renewals = new Map<string, Promise<unknown>>();

  async call<T>(login: string | undefined, work: () => Promise<T>): Promise<T> {
    if (login === undefined) return await work();
    while (this.renewals.has(login)) await this.renewals.get(login);
    const calls = this.calls.get(login) ?? new Set();
    this.calls.set(login, calls);
    const call = work();
    calls.add(call);
    try {
      return await call;
    } finally {
      calls.delete(call);
      if (calls.size === 0) this.calls.delete(login);
    }
  }
  /** Null if calls of this login did not end in time. Nothing was renewed then. */
  async renew<T>(login: string, work: () => Promise<T>): Promise<T | null> {
    while (this.renewals.has(login)) await this.renewals.get(login);
    const renewal = this.after_calls(login).then((free) => (free ? work() : null));
    const ended = renewal.then(
      () => {},
      () => {},
    );
    this.renewals.set(login, ended);
    void ended.then(() => this.renewals.delete(login));
    return await renewal;
  }
  private async after_calls(login: string): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const too_long = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), WAIT_FOR_CALLS_MILLISECONDS);
    });
    const ended = Promise.allSettled(this.calls.get(login) ?? []).then(() => true);
    return await Promise.race([ended, too_long]).finally(() => clearTimeout(timer));
  }
}
