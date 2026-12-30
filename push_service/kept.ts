/** What one running copy of the front keeps for a short time, only in memory. */
import { hash_of, hex_of } from './common.ts';
import { HeldHealth } from './health.ts';

const MOST_WAITS = 1000;

export class KeptAnswers {
  readonly health = new HeldHealth();
  readonly waits = new KeptWaits();
}
/** Until when the proofs of a network wait. A network is only a hash. */
class KeptWaits {
  /** Cloudflare gives random bytes only during a request. */
  private secret: string | undefined;
  private readonly until = new Map<string, number>();
  private name(near: string): Promise<string> {
    this.secret ??= hex_of(crypto.getRandomValues(new Uint8Array(32)).buffer);
    return hash_of(`${this.secret} ${near}`);
  }
  forget(now: number): void {
    for (const [name, until] of this.until) if (until <= now) this.until.delete(name);
  }
  /** Seconds that are left. */
  async left(near: string, now: number): Promise<number> {
    const until = this.until.get(await this.name(near)) ?? 0;
    return Math.max(0, Math.ceil((until - now) / 1000));
  }
  async keep(near: string, seconds: number, now: number): Promise<void> {
    const name = await this.name(near);
    this.until.delete(name);
    this.until.set(name, now + seconds * 1000);
    if (this.until.size > MOST_WAITS) this.until.delete(this.until.keys().next().value!);
  }
}
