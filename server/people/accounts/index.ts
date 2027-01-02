import type { TransactionSql } from '../../core/database/contracts.ts';
import type { Permissions } from '../../connections/permissions/index.ts';

export const PEOPLE = { built_in: 'people', name: 'People' };
type Cleanup = (tx: TransactionSql, account_id: string) => void;

export class PeopleAccounts {
  private readonly cleanups = new Set<Cleanup>();
  private readonly reading = new Map<string, Set<AbortController>>();

  on_account_gone(clear: Cleanup): void {
    this.cleanups.add(clear);
  }

  account_gone(tx: TransactionSql, permissions: Permissions, account_id: string): void {
    permissions.take_back_built_in(tx, account_id, PEOPLE);
    const reads = this.reading.get(account_id);
    this.reading.delete(account_id);
    for (const read of reads ?? []) read.abort();
    for (const clear of this.cleanups) clear(tx, account_id);
  }

  /** A late answer must stay canceled even if the User turns the account back on. */
  async read<T>(account_id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const reads = this.reading.get(account_id) ?? new Set<AbortController>();
    this.reading.set(account_id, reads);
    const read = new AbortController();
    reads.add(read);
    const { signal } = read;
    const stopped = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
    try {
      return await Promise.race([work(signal), stopped]);
    } finally {
      reads.delete(read);
      if (!reads.size && this.reading.get(account_id) === reads) this.reading.delete(account_id);
    }
  }
}
