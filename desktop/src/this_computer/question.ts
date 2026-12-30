// "Should agents work on this Mac too?": asked once for each home, and what a Yes needs from it.
import { words } from './system';
import type { HomeToJoin } from './setup';

/** What the app keeps for a home, by the home's identity. A credential is never kept. */
interface KeptAnswer {
  no?: true;
  /** The home registered this Mac. A join that did not finish takes the same machine again. */
  machine?: { home_url: string; machine_id: string };
}

/** The question that waits for an answer. A new home goes on with its own setup afterwards. */
export interface OpenQuestion {
  address: string;
  home: string;
  newHome: boolean;
}

export interface KeptQuestion {
  open?: OpenQuestion;
  answers?: Record<string, KeptAnswer>;
}

export interface ThisMacQuestionHost {
  /** Whether this Mac can work for a home elsewhere. */
  canJoin(): boolean;
  read(): KeptQuestion;
  write(kept: KeptQuestion): void;
  /** What tells the home at the address from every other one. Null when it does not say. */
  identity(address: string): Promise<string | null>;
  request(url: string, init?: RequestInit): Promise<Response>;
  /** What the home calls this Mac. */
  macName(): string;
}

/** The home answered that it does not take the request. */
class Refused extends Error {}

export class ThisMacQuestion {
  constructor(private readonly host: ThisMacQuestionHost) {}

  /**
   * The open question about the home at this address. It outlives the window and the app. It stays
   * open while a join runs, which soon makes the folders that `canJoin` looks for.
   */
  open(address: string | null): OpenQuestion | null {
    const { open } = this.host.read();
    return open?.address === address ? open : null;
  }

  /** Whether to ask. Not after an answer, and not on a Mac that already has Regular Staff. */
  async ask(address: string, newHome: boolean): Promise<boolean> {
    if (!this.host.canJoin()) return false;
    const home = await this.host.identity(address);
    if (home === null || this.host.read().answers?.[home]?.no) return false;
    this.host.write({ ...this.host.read(), open: { address, home, newHome } });
    return true;
  }

  no({ home }: OpenQuestion): void {
    this.keep(home, { no: true });
    this.close();
  }

  close(): void {
    const { answers } = this.host.read();
    this.host.write({ answers });
  }

  /** The home removed this Mac, so nothing about it stays. */
  forget(): void {
    this.host.write({});
  }

  /** The machine that this Mac is in the home. */
  machine({ home }: OpenQuestion): string | null {
    return this.host.read().answers?.[home]?.machine?.machine_id ?? null;
  }

  homeToJoin({ address, home }: OpenQuestion): HomeToJoin {
    return {
      revision: async () => {
        const { app_sha } = await this.request(`${address}/api/meta`) as { app_sha?: unknown };
        if (typeof app_sha !== 'string' || !/^[0-9a-f]{40}$/.test(app_sha))
          throw new Error(`Your Regular Staff has no released version, so this ${words.computer} cannot work for it.`);
        return app_sha;
      },
      grant: async () => {
        const kept = this.host.read().answers?.[home]?.machine;
        if (kept) {
          try {
            const { credential } = await this.request(`${address}/api/machines/${kept.machine_id}/credential`, {}) as { credential: string };
            return { ...kept, credential };
          } catch (error) {
            // The person removed that machine, so the home makes a new one. Any other problem ends
            // this try, or the home collects a machine for each one.
            if (!(error instanceof Refused)) throw error;
          }
        }
        const { home_url, machine_id, credential } = await this.request(`${address}/api/machines/join-command`, { name: this.host.macName() }) as
          { home_url: string; machine_id: string; credential: string };
        this.keep(home, { machine: { home_url, machine_id } });
        return { home_url, machine_id, credential };
      },
    };
  }

  private keep(home: string, answer: KeptAnswer): void {
    const kept = this.host.read();
    this.host.write({ ...kept, answers: { ...kept.answers, [home]: { ...kept.answers?.[home], ...answer } } });
  }

  private async request(url: string, body?: unknown): Promise<unknown> {
    const response = await this.host.request(url, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
      .catch(() => { throw new Error('Your Regular Staff did not answer. Try again.'); });
    const answer = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
    if (response.ok && answer) return answer;
    const problem = typeof answer?.error?.message === 'string' ? answer.error.message : `Your Regular Staff did not take this ${words.computer}. Try again.`;
    throw response.status >= 400 && response.status < 500 ? new Refused(problem) : new Error(problem);
  }
}
