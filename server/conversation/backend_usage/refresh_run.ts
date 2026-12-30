/**
 * One usage refresh. Every caller joins the run under way, so the page, the popover and the
 * iPhone show the same progress. Limits have one run over every machine and backend. Recorded
 * usage has one for each machine in a window. The run is kept in memory: a restart ends it, and
 * the saved figures and failures stay.
 */
import type { AccountKey } from '../account_readings/index.ts';
export type UsageRefreshPair = AccountKey;
export interface UsageRefreshView<Member = UsageRefreshPair> {
  /** Every member the running refresh asks. Empty when no refresh runs. */
  readonly members: readonly Member[];
  /** The keys of the members that have not answered yet. */
  readonly pending: ReadonlySet<string>;
}
export function usage_refresh_pair_key(pair: UsageRefreshPair): string {
  return JSON.stringify([pair.machine_id, pair.backend_key, pair.account_id]);
}
export class UsageRefreshRun<Member = UsageRefreshPair> {
  readonly #key: (member: Member) => string;
  #members: readonly Member[] = [];
  #pending = new Set<string>();
  #running: Promise<void> | null = null;

  constructor(key: (member: Member) => string) {
    this.#key = key;
  }
  view(): UsageRefreshView<Member> {
    return { members: this.#members, pending: this.#pending };
  }
  /**
   * Start a run, or join the one under way. `announce` tells open screens to read again: when the
   * run starts, when each member answers, and when the run ends.
   */
  start(
    members: readonly Member[],
    refresh: (member: Member) => Promise<void>,
    announce: () => void,
  ): Promise<void> {
    if (this.#running !== null) return this.#running;
    if (members.length === 0) return Promise.resolve();
    this.#members = [...members];
    this.#pending = new Set(members.map(this.#key));
    announce();
    this.#running = Promise.all(
      members.map(async (member) => {
        try {
          await refresh(member);
        } catch (error) {
          console.error(`usage refresh failed ${this.#key(member)}`, error);
        } finally {
          this.#pending.delete(this.#key(member));
          announce();
        }
      }),
    ).then(() => {
      this.#members = [];
      this.#running = null;
      announce();
    });
    return this.#running;
  }
}
