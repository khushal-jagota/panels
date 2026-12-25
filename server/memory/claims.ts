import { PlannerError } from '../core/contracts.ts';
import type { Brain } from './brain/brain.ts';
import type { FoundClaim, WaitingClaim } from './contracts.ts';

export interface ClaimsOptions {
  readonly brain: Pick<Brain, 'claims' | 'judge'>;
  /** Review shows how many wait, also while GBrain does not run. */
  save_waiting(claims: readonly FoundClaim[]): void;
}

const PAGE_IS_GONE = 'The page is gone. Reject this claim.';
const TRY_AGAIN = 'This did not work. Try again.';

/** The claims of the nights that wait for the User, and the work of the answers. */
export class Claims {
  readonly #options: ClaimsOptions;
  /** Null while the memory or its claims are off. */
  #waiting: readonly WaitingClaim[] | null = null;
  /** Also those that GBrain has, because a read that began before still finds them. */
  readonly #judged = new Set<number>();
  readonly #answers: { readonly claim: FoundClaim; readonly accepted: boolean }[] = [];
  #work: Promise<void> | null = null;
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
        .filter(({ id }) => !this.#judged.has(id))
        .map((claim) => ({ ...claim, problem: problems.get(claim.id) ?? null })),
    );
  }
  /** GBrain keeps the claims, and they come back with the next read. */
  hide(): void {
    this.#waiting = null;
    this.#options.save_waiting([]);
  }
  /** They leave the list at once. GBrain needs some time for each, so it works after this. */
  judge(ids: readonly number[], accepted: boolean): void {
    const judged = this.list().filter(({ id }) => ids.includes(id));
    for (const claim of judged) {
      this.#judged.add(claim.id);
      this.#answers.push({ claim, accepted });
    }
    this.#wait_for(this.list().filter((claim) => !judged.includes(claim)));
    this.#work ??= this.#give_answers().finally(() => (this.#work = null));
  }
  /** GBrain stops. A claim whose answer it does not have comes back with the next read. */
  drop_answers(): void {
    for (const { claim } of this.#answers.splice(0)) this.#judged.delete(claim.id);
  }
  async settled(): Promise<void> {
    await this.#work;
  }

  async #give_answers(): Promise<void> {
    for (let next; (next = this.#answers.shift());) {
      const { claim, accepted } = next;
      let problem: string | null = null;
      try {
        if (!(await this.#options.brain.judge(claim, accepted))) problem = PAGE_IS_GONE;
      } catch (error) {
        problem = TRY_AGAIN;
        console.error(`GBrain did not take the answer to claim ${claim.id}`, error);
      }
      if (problem === null) continue;
      this.#judged.delete(claim.id);
      if (this.#waiting !== null) this.#wait_for([{ ...claim, problem }, ...this.#waiting]);
    }
  }
  #wait_for(claims: readonly WaitingClaim[]): void {
    this.#waiting = claims;
    this.#options.save_waiting(claims);
  }
}
