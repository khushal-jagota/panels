/** Signs removed accounts out and deletes their login folders, on the word of home alone. */
import { join } from 'node:path';
import type { AgentAccountFolder } from '../../wire.generated.ts';
import { capped_failure_text } from '../../../conversation/logic/backend_events.ts';
import { MAX_WORKSPACE_STATE_IDS } from '../configuration.ts';
import type { MachineAdapterHost } from '../adapters.ts';
import type { MachineCatalog } from '../catalog/index.ts';
import { error_code } from '../file_metadata.ts';
import type { MachineRunnerContract } from '../runner/lifecycle_contracts.ts';
import {
  clear_outcome,
  delete_login_folder,
  login_folders_on_disk,
  outcomes,
  read_outcome,
  write_outcome,
} from './delete.ts';
import type { Git, UnsavedWork } from './work_folders.ts';
import { LOGIN_FOLDERS, type AddedAccount } from './index.ts';
import { LeavingSignOuts, tries_in_an_hour } from './sign_out.ts';

const QUESTION_INTERVAL_SECONDS = 60;
/** One try with each question makes an hour in which the machine runs and home answers. */
export const TRIES = tries_in_an_hour(QUESTION_INTERVAL_SECONDS);
const REASON_MAX_CHARACTERS = 200;
/** The limit of the wire. The path of the work must fit. */
const WORK_MAX_CHARACTERS = 500;
/** A check of unsaved work can ask origin, so not each question makes one. */
const WORK_CHECK_SECONDS = 600;

export interface RemovedAccountsOptions {
  readonly executor_root: string;
  readonly adapters: Pick<MachineAdapterHost, 'drivers' | 'login_folders'>;
  readonly catalog: Pick<MachineCatalog, 'end_account' | 'sign_out_account'>;
  readonly client: {
    /** Null from a home that is too old for the question. */
    removed_accounts(
      folders: readonly AgentAccountFolder[],
      signal: AbortSignal,
    ): Promise<readonly AgentAccountFolder[] | null>;
  };
  readonly runner: Pick<MachineRunnerContract, 'can_still_use_account'>;
  readonly git: Git;
  readonly warn: (message: string) => void;
}
const key_of = ({ program, account_id }: AddedAccount) => `${program}/${account_id}`;

/** What the person reads. The error of a delete can name a path of this process alone. */
export function delete_failure(error: unknown): string {
  const code = error_code(error);
  if (code === 'EACCES' || code === 'EPERM')
    return 'This machine account has no right to delete its folder.';
  return capped_failure_text(
    error instanceof Error ? error.message : String(error),
    REASON_MAX_CHARACTERS,
  );
}
function work_stays([first, ...others]: readonly UnsavedWork[]): string {
  const more = others.length ? ` And ${others.length} more.` : '';
  const work = `${first!.path}: ${first!.reasons.join(', ')}.`;
  return `The login itself is deleted. This work is only there: ${capped_failure_text(work, WORK_MAX_CHARACTERS - 80)}${more}`;
}
/** The recorded usage inside the login folder. */
export async function session_folders(
  { drivers, login_folders }: Pick<MachineAdapterHost, 'drivers' | 'login_folders'>,
  executor_root: string,
  { program, account_id }: AddedAccount,
): Promise<string[]> {
  const usage = drivers.find(({ instance_id }) => instance_id === program)?.transcript_usage;
  if (usage === undefined) return [];
  const folder = join(executor_root, LOGIN_FOLDERS, program, account_id);
  const own = login_folders.usage_folders().find((one) => one.folder === folder);
  return own === undefined ? [] : [...((await usage(own.environment))?.home_directories ?? [])];
}

export class RemovedAccounts {
  private readonly options: RemovedAccountsOptions;
  private next_question = 0;
  private readonly sign_outs = new LeavingSignOuts(QUESTION_INTERVAL_SECONDS);
  private readonly unsaved_work = new Map<string, { reason: string; next_check: number }>();
  private readonly failed_deletes = new Map<string, { tries: number; reason: string }>();
  constructor(options: RemovedAccountsOptions) {
    this.options = options;
  }
  async cleanup(signal: AbortSignal): Promise<void> {
    if (performance.now() / 1000 < this.next_question) return;
    this.next_question = performance.now() / 1000 + QUESTION_INTERVAL_SECONDS;
    const { executor_root } = this.options;
    const accounts = login_folders_on_disk(executor_root);
    const present = new Set(accounts.map(key_of));
    // Home may only hear that a login is deleted when its folder is gone.
    const ended = (await outcomes(executor_root)).filter(
      ({ account }) => !present.has(key_of(account)),
    );
    const folders: AgentAccountFolder[] = [
      ...accounts.map((account) => {
        const failed = this.failed_deletes.get(key_of(account));
        return failed !== undefined && failed.tries >= TRIES
          ? { ...account, stays_because: failed.reason }
          : account;
      }),
      ...ended.map(({ account, outcome }) => ({ ...account, outcome })),
    ];
    const removed = await this.removed(folders, signal);
    if (removed === null) return;
    for (const { account } of ended) await clear_outcome(executor_root, account);
    for (const account of accounts)
      if (removed.has(key_of(account))) await this.remove(account, signal);
      else await this.stay(account);
  }
  private async removed(
    folders: readonly AgentAccountFolder[],
    signal: AbortSignal,
  ): Promise<Set<string> | null> {
    const removed = new Set<string>();
    for (let offset = 0; offset < folders.length; offset += MAX_WORKSPACE_STATE_IDS) {
      const answer = await this.options.client.removed_accounts(
        folders.slice(offset, offset + MAX_WORKSPACE_STATE_IDS),
        signal,
      );
      signal.throwIfAborted();
      if (answer === null) return null;
      for (const account of answer) removed.add(key_of(account));
    }
    return removed;
  }
  /** Home does not call the account removed, for example after a restore. A later removal starts anew. */
  private async stay(account: AddedAccount): Promise<void> {
    const { executor_root, adapters } = this.options;
    if ((await read_outcome(executor_root, account)) !== null)
      await clear_outcome(executor_root, account);
    this.forget(account);
    adapters.login_folders.stay(account);
  }
  private forget(account: AddedAccount): void {
    this.sign_outs.forget(account);
    this.failed_deletes.delete(key_of(account));
    this.unsaved_work.delete(key_of(account));
  }
  private login_stays(account: AddedAccount, reason: string): void {
    const key = key_of(account);
    const before = this.failed_deletes.get(key);
    this.failed_deletes.set(key, { tries: (before?.tries ?? 0) + 1, reason });
    if (before?.reason !== reason)
      this.options.warn(`Could not delete the login of a removed account ${key}: ${reason}`);
  }
  private async remove(account: AddedAccount, signal: AbortSignal): Promise<void> {
    const { adapters, runner } = this.options;
    // The account must leave before the look at the agents, or a start can come between.
    adapters.login_folders.leave(account);
    try {
      if (await runner.can_still_use_account(account.program, account.account_id))
        return this.login_stays(account, 'An agent can still run with it.');
      // The removals before this one can take minutes, so the first answer can be old.
      if (!(await this.removed([account], signal))?.has(key_of(account)))
        return await this.stay(account);
      const work = this.unsaved_work.get(key_of(account));
      if (work !== undefined && performance.now() / 1000 < work.next_check)
        return this.login_stays(account, work.reason);
      if (!(await this.sign_out(account, signal))) return;
      const unsaved = await delete_login_folder(
        this.options.executor_root,
        account,
        await session_folders(adapters, this.options.executor_root, account),
        this.options.git,
        signal,
      );
      if (unsaved.length) {
        const reason = work_stays(unsaved);
        const next_check = performance.now() / 1000 + WORK_CHECK_SECONDS;
        this.unsaved_work.set(key_of(account), { reason, next_check });
        return this.login_stays(account, reason);
      }
      this.forget(account);
      adapters.login_folders.stay(account);
    } catch (error) {
      signal.throwIfAborted();
      this.login_stays(account, delete_failure(error));
    }
  }
  /** True when the folder can go. */
  private async sign_out(account: AddedAccount, signal: AbortSignal): Promise<boolean> {
    const { executor_root, catalog } = this.options;
    await catalog.end_account(account);
    if ((await read_outcome(executor_root, account)) !== null) return true;
    const outcome = await this.sign_outs.sign_out(account, catalog);
    signal.throwIfAborted();
    if (outcome === 'try_again') return false;
    await write_outcome(executor_root, account, outcome);
    return true;
  }
}
