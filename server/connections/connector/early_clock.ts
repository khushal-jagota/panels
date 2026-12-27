import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The connector renews only a login that ends within a minute. So a renewal sees a later clock. The
 * clock goes back when the token request leaves, or the store saves a wrong end time.
 */
export class EarlyClock {
  private readonly renewal = new AsyncLocalStorage<{ ahead: number }>();
  private readonly real_now = Date.now;
  constructor() {
    Date.now = () => this.real_now.call(Date) + (this.renewal.getStore()?.ahead ?? 0);
  }

  async renew<T>(expires_at: number, work: () => Promise<T>): Promise<T> {
    const ahead = Math.max(0, expires_at - this.real_now.call(Date));
    return await this.renewal.run({ ahead }, work);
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
