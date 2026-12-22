// "Should agents work on this Mac too?": asked once for each home, and what a Yes needs from it.
import type { HomeToJoin } from './setup';

/** What the app keeps for a home, by the home's identity. A credential is never kept. */
export interface KeptAnswer {
  no?: true;
  /** The home registered this Mac, and the join did not finish. The next try takes the same machine. */
  machine?: { home_url: string; machine_id: string };
}

export interface ThisMacQuestionHost {
  /** Whether this Mac can work for a home elsewhere. */
  canJoin(): boolean;
  read(): Record<string, KeptAnswer>;
  write(answers: Record<string, KeptAnswer>): void;
  /** What tells the home at the address from every other one. */
  identity(address: string): Promise<string>;
  request(url: string, init?: RequestInit): Promise<Response>;
  /** What the home calls this Mac. */
  macName(): string;
}

export class ThisMacQuestion {
  constructor(private readonly host: ThisMacQuestionHost) {}

  /** Whether to ask. Not after a No, and not on a Mac that already has Regular Staff. */
  async due(address: string): Promise<boolean> {
    return this.host.canJoin() && !(this.host.read()[await this.host.identity(address)]?.no);
  }

  async no(address: string): Promise<void> {
    await this.keep(address, { no: true });
  }

  /** The machine that the last join of this home used. */
  async machine(address: string): Promise<string | null> {
    return this.host.read()[await this.host.identity(address)]?.machine?.machine_id ?? null;
  }

  homeToJoin(address: string): HomeToJoin {
    return {
      revision: async () => {
        const { app_sha } = await this.ask(`${address}/api/meta`) as { app_sha?: unknown };
        if (typeof app_sha !== 'string' || !/^[0-9a-f]{40}$/.test(app_sha))
          throw new Error('Your Regular Staff has no released version, so this Mac cannot work for it.');
        return app_sha;
      },
      grant: async () => {
        const kept = this.host.read()[await this.host.identity(address)]?.machine;
        if (kept) {
          // The person can have removed that machine. Then the home makes a new one.
          const again = await this.ask(`${address}/api/machines/${kept.machine_id}/credential`, {}).catch(() => null);
          if (again) return { ...kept, credential: (again as { credential: string }).credential };
        }
        const { home_url, machine_id, credential } = await this.ask(`${address}/api/machines/join-command`, { name: this.host.macName() }) as
          { home_url: string; machine_id: string; credential: string };
        await this.keep(address, { machine: { home_url, machine_id } });
        return { home_url, machine_id, credential };
      },
    };
  }

  private async keep(address: string, answer: KeptAnswer): Promise<void> {
    this.host.write({ ...this.host.read(), [await this.host.identity(address)]: answer });
  }

  private async ask(url: string, body?: unknown): Promise<unknown> {
    const response = await this.host.request(url, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
      .catch(() => { throw new Error('Your Regular Staff did not answer. Try again.'); });
    const answer = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
    if (response.ok && answer) return answer;
    throw new Error(typeof answer?.error?.message === 'string' ? answer.error.message : 'Your Regular Staff did not take this Mac. Try again.');
  }
}
