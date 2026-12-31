import { find_account } from '../../agent_accounts/index.ts';
import { list_readings } from '../../conversation/account_readings/index.ts';
import type { Database } from '../../core/database/contracts.ts';
import { read_machine } from '../../machines/data.ts';
import type { FileUpdateAttemptStore } from './attempts.ts';
import type { UpdateAttempt } from './contracts.ts';
import type { LostSignIn } from './view_contracts.d.ts';

const FIELD = 'signed_in_accounts';
type Account = { machine_id: string; backend_key: string; account_id: string };
const same = (a: Account, b: Account) =>
  a.machine_id === b.machine_id && a.backend_key === b.backend_key && a.account_id === b.account_id;

/** The accounts that were signed in before an Update and are signed out after it. */
export class LostSignIns {
  private readonly store: FileUpdateAttemptStore;
  private readonly database: Database;
  private readonly agent_of: (backend_key: string) => string;
  /** Null when nothing waits for the end of the Update. */
  private before: { attempt_id: string; accounts: Account[] } | null = null;

  constructor(
    store: FileUpdateAttemptStore,
    database: Database,
    agent_of: (backend_key: string) => string,
  ) {
    this.store = store;
    this.agent_of = agent_of;
    this.database = database;
    const attempt = store.read();
    // The first start of the new version. No machine moved a folder yet.
    if (attempt?.state === 'installing')
      this.before = { attempt_id: attempt.attempt_id, accounts: this.accounts('authenticated') };
  }
  private accounts(state: 'authenticated' | 'unauthenticated'): Account[] {
    return this.database.read((sql) =>
      list_readings(sql)
        .filter(({ snapshot }) => snapshot?.identity?.status === state)
        .map(({ machine_id, backend_key, account_id }) => ({
          machine_id,
          backend_key,
          account_id,
        })),
    );
  }
  /** The installer owns the attempt before it is done. */
  save(): void {
    if (this.before === null) return;
    const { attempt_id, accounts } = this.before;
    const attempt = this.store.read();
    if (attempt?.attempt_id !== attempt_id || attempt.state === 'failed') this.before = null;
    else if (attempt.state === 'done') {
      this.store.change(attempt_id, new Set(['done'] as const), (current) => ({
        ...current,
        extra: { ...current.extra, [FIELD]: accounts },
      }));
      this.before = null;
    }
  }
  report(attempt: UpdateAttempt | null): LostSignIn[] {
    const before = attempt?.state === 'done' ? (attempt.extra[FIELD] as Account[] | undefined) : [];
    if (!before?.length) return [];
    const out = this.accounts('unauthenticated').filter((now) =>
      before.some((was) => same(was, now)),
    );
    return this.database.read((sql) =>
      out.flatMap((account) => {
        const { name } = find_account(sql, account.account_id) ?? {};
        return name
          ? [
              {
                ...account,
                agent: this.agent_of(account.backend_key),
                name,
                machine: read_machine(sql, account.machine_id).name,
              },
            ]
          : [];
      }),
    );
  }
}
