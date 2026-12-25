/**
 * The order of the calls of each login, inside the connector process. Some services end the old
 * login at once when it is renewed, so a renewal waits for the running calls and new calls wait for
 * the renewal. The lock is here because a call can go on after the home stopped waiting for it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** With the 30 seconds of a token request, a waiting call still has a minute of its own. */
const WAIT_FOR_CALLS_MILLISECONDS = 30_000;

export class LoginTurns {
  private readonly calls = new Map<string, Set<Promise<unknown>>>();
  private readonly renewals = new Map<string, Promise<unknown>>();
  /**
   * The connector renews only a login that ends within a minute. So this one call sees a later
   * clock. The clock goes back when the token request leaves, or the store saves a wrong end time.
   */
  private readonly renewal = new AsyncLocalStorage<{ ahead: number }>();
  private readonly real_now = Date.now;
  constructor() {
    Date.now = () => this.real_now.call(Date) + (this.renewal.getStore()?.ahead ?? 0);
  }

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
  async renew<T>(login: string, expires_at: number, work: () => Promise<T>): Promise<T | null> {
    while (this.renewals.has(login)) await this.renewals.get(login);
    const renewal = this.after_calls(login).then((free) =>
      free
        ? this.renewal.run({ ahead: Math.max(0, expires_at - this.real_now.call(Date)) }, work)
        : null,
    );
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

  /** A renewal sends only its token request, and not the request that made the connector renew. */
  may_send(operation: string): boolean {
    return this.renewal.getStore() === undefined || operation === 'oauth';
  }
  request_leaves(): void {
    const renewal = this.renewal.getStore();
    if (renewal) renewal.ahead = 0;
  }
}
