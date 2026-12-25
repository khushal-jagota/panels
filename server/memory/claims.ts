import { PlannerError } from '../core/contracts.ts';
import type { Brain } from './brain/brain.ts';
import type { FoundClaim, WaitingClaim } from './contracts.ts';

export interface ClaimsOptions {
  readonly brain: Pick<Brain, 'claims' | 'judge'>;
  /** Review shows how many wait, also while GBrain does not run. */
  save_waiting(claims: readonly FoundClaim[]): void;
}

/** The claims of the nights that wait for the User, and the work of the answers. */
export class Claims {
  readonly #options: ClaimsOptions;
  /** Null while the memory or its claims are off. */
  #waiting: readonly WaitingClaim[] | null = null;
  readonly #being_judged = new Set<number>();
  #work: Promise<void> = Promise.resolve();
  constructor(options: ClaimsOptions) {
    this.#options = options;
  }
  list(): readonly WaitingClaim[] {
    if (this.#waiting === null)
      throw new PlannerError('memory_not_ready', 'The memory starts now. Try again in a minute.');
    return this.#waiting;
  }
  /** Asks GBrain again, because the night can find more. */
  async read(): Promise<void> {
    const found = await this.#options.brain.claims();
    const problems = new Map(this.#waiting?.map(({ id, problem }) => [id, problem]));
    this.#wait_for(
      found
        .filter(({ id }) => !this.#being_judged.has(id))
        .map((claim) => ({ ...claim, problem: problems.get(claim.id) ?? null })),
    );
  }
  /** GBrain keeps the claims, and they come back with the next read. */
  hide(): void {
    this.#waiting = null;
    this.#options.save_waiting([]);
  }
  /** They leave the list at once. GBrain can need some seconds for each, so it works after this. */
  judge(ids: readonly number[], accepted: boolean): void {
    const judged = this.list().filter(({ id }) => ids.includes(id));
    for (const claim of judged) {
      this.#being_judged.add(claim.id);
      this.#work = this.#work.then(() => this.#judge(claim, accepted));
    }
    this.#wait_for(this.list().filter((claim) => !judged.includes(claim)));
  }
  async settled(): Promise<void> {
    await this.#work;
  }

  async #judge(claim: FoundClaim, accepted: boolean): Promise<void> {
    let problem: string | null = null;
    try {
      await this.#options.brain.judge(claim, accepted);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      console.error('GBrain did not take the answer to a claim', error);
    }
    this.#being_judged.delete(claim.id);
    if (problem !== null && this.#waiting !== null)
      this.#wait_for([{ ...claim, problem }, ...this.#waiting]);
  }
  #wait_for(claims: readonly WaitingClaim[]): void {
    this.#waiting = claims;
    this.#options.save_waiting(claims);
  }
}
