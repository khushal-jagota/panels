/** How long the sign-out of an account that leaves is tried, and what follows. */
import type { AddedAccount } from './index.ts';
import type { RemovalOutcome } from './delete.ts';

/** `not_promised`: this machine code has no sign-out that ends every login in the folder. */
export type SignOutResult = 'signed_out' | 'failed' | 'not_promised';
export const tries_in_an_hour = (seconds_between: number) => 3600 / seconds_between;

export class LeavingSignOuts {
  private readonly tries: number;
  private readonly failed = new Map<string, number>();
  constructor(seconds_between_tries: number) {
    this.tries = tries_in_an_hour(seconds_between_tries);
  }
  /** `try_again` holds the folder back. With an outcome, the folder can go. */
  async sign_out(
    account: AddedAccount,
    catalog: { sign_out_account(account: AddedAccount): Promise<SignOutResult> },
  ): Promise<RemovalOutcome | 'try_again'> {
    const result = await catalog.sign_out_account(account);
    if (result === 'signed_out') return 'deleted';
    if (result === 'failed') {
      const key = `${account.program}/${account.account_id}`;
      const tries = (this.failed.get(key) ?? 0) + 1;
      this.failed.set(key, tries);
      if (tries < this.tries) return 'try_again';
    }
    // Home knows if the person was promised a sign-out.
    return 'sign_out_failed';
  }
  forget({ program, account_id }: AddedAccount): void {
    this.failed.delete(`${program}/${account_id}`);
  }
}
