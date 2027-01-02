/** The accounts of a person at each agent program. The logins themselves stay on the machines. */
import { newId } from '../core/ids.ts';
import { FIRST_PERSON } from '../core/authority/person.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { BUILT_IN_MANIFESTS, built_in_driver_of } from '../drivers/built_in_manifests.ts';
import {
  MACHINE_CODE_OLD,
  account_not_signed_in,
  account_removed,
} from '../ticket_workspaces/start_failures.ts';
import { read_machine } from '../machines/data.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { read_account, list_readings } from '../conversation/account_readings/index.ts';
import { machine_takes_accounts } from '../executor/machine_drivers.ts';
import { is_marked as uses_home_sign_ins } from '../agent_sign_ins/data.ts';

export interface AgentAccount {
  readonly account_id: string;
  readonly program: string;
  readonly name: string;
  readonly is_default: boolean;
  readonly removed_at: number | null;
}
export type AccountForStart = { readonly account_id: string } | { readonly refusal: string };

const FIRST_NAME = 'Personal';
const NAME = /^[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+)*$/u;
const NAME_MAX_CHARS = 24;
/** The one owner of today. */
export const OWNER = [FIRST_PERSON.kind, FIRST_PERSON.id] as const;

const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
export function account_is_removed(sql: ReadSql, account_id: string): boolean {
  return find_account(sql, account_id)?.removed_at != null;
}
function read_rows(sql: ReadSql, where: string, value: string): AgentAccount[] {
  return sql
    .all<Omit<AgentAccount, 'is_default'> & { is_default: number }>(
      `SELECT account_id,backend_key AS program,name,is_default,removed_at FROM agent_accounts
       WHERE ${where} AND owner_kind=? AND owner_id=? ORDER BY created_at,rowid`,
      [value, ...OWNER],
    )
    .map((row) => ({ ...row, is_default: Boolean(row.is_default) }));
}
/** A maker and its local driver have separate picker rows but the same login. */
const shared = BUILT_IN_MANIFESTS.flatMap(({ driver_kind, manifest }) =>
  manifest.accounts_from ? [{ program: String(driver_kind), parent: manifest.accounts_from }] : [],
);
export function account_choices(account: AgentAccount): string[] {
  return [
    account.account_id,
    ...shared
      .filter((item) => item.parent === account.program)
      .map(({ program }) => shared_id(program, account)),
  ];
}
function shared_id(program: string, account: AgentAccount) {
  return account.account_id === account.program ? program : `${program}-${account.account_id}`;
}
function accounts_of(sql: ReadSql, program: string, removed: boolean): AgentAccount[] {
  const parent = built_in_driver_of(program)?.manifest.accounts_from;
  const rows = read_rows(
    sql,
    removed ? 'removed_at IS NOT NULL AND backend_key=?' : 'removed_at IS NULL AND backend_key=?',
    parent ?? program,
  );
  return parent
    ? rows.map((account) => ({ ...account, program, account_id: shared_id(program, account) }))
    : rows;
}
export function find_account(sql: ReadSql, account_id: string): AgentAccount | undefined {
  const alias = shared.find(
    ({ program }) => account_id === program || account_id.startsWith(program + '-'),
  );
  if (!alias) return read_rows(sql, 'account_id=?', account_id)[0];
  const id =
    account_id === alias.program ? alias.parent : account_id.slice(alias.program.length + 1);
  const account = read_rows(sql, 'account_id=?', id)[0];
  return account?.program === alias.parent && shared_id(alias.program, account) === account_id
    ? { ...account, program: alias.program, account_id }
    : undefined;
}
export function list_accounts(sql: ReadSql, program: string): AgentAccount[] {
  return accounts_of(sql, program, false);
}
export function list_removed_accounts(sql: ReadSql, program: string): AgentAccount[] {
  return accounts_of(sql, program, true);
}

/**
 * A person sees the name of an account only while its program has several.
 */
export function account_name_to_show(
  sql: ReadSql,
  program: string,
  account_id: string,
  machine_id: string,
): string | null {
  const several = list_accounts(sql, program).some((account) => account.account_id !== account_id);
  return several ? (find_account(sql, account_id)?.name ?? null) : null;
}

/** Older cloud computers can request only the original sign-in. */
export function runs_on_first_account(sql: ReadSql, machine_id: string): boolean {
  return uses_home_sign_ins(sql, machine_id) && !machine_takes_accounts(sql, machine_id);
}

/** Only for the first message from an older iPhone app that changes programs. */
export function initial_account(sql: ReadSql, program: string, runs_on?: string): string {
  if (runs_on !== undefined && runs_on_first_account(sql, runs_on)) return program;
  return list_accounts(sql, program).find((one) => one.is_default)?.account_id ?? program;
}
export function account_for_start(
  sql: ReadSql,
  named: { program: string; account_id: string; machine_id?: string; runs_on?: string },
): AccountForStart {
  const { program, machine_id } = named;
  const account_id = named.account_id;
  if (!account_id) return { refusal: 'Choose an account.' };
  // The first account is the login that the machine has itself. It needs no row and no new code.
  const account = find_account(sql, account_id);
  if (account === undefined && account_id !== program)
    return { refusal: 'This account does not exist.' };
  if (account !== undefined && account.program !== program)
    return { refusal: `The account "${account.name}" is for another agent.` };
  if (account?.removed_at != null) return { refusal: account_removed(account.name) };
  if (
    machine_id !== undefined &&
    account_id !== program &&
    built_in_driver_of(program)?.manifest.accounts_from &&
    !read_presence(sql, machine_id)?.lease?.cloud_accounts
  )
    return { refusal: MACHINE_CODE_OLD };
  if (
    account_id !== program &&
    machine_id !== undefined &&
    !machine_takes_accounts(sql, machine_id)
  )
    return { refusal: MACHINE_CODE_OLD };
  return { account_id };
}

/** Validate both at admission and after a queued message has waited for the previous turn. */
export function account_switch_refusal(
  sql: ReadSql,
  program: string,
  account_id: string,
  machine_id: string,
  changing_program = false,
): string | null {
  const account = account_for_start(sql, { program, account_id, machine_id });
  if ('refusal' in account) return account.refusal;
  if (!changing_program && !built_in_driver_of(program)?.client.switches_chat_account)
    return 'This agent cannot change accounts in a chat.';
  if (
    !machine_takes_accounts(sql, machine_id) ||
    !read_presence(sql, machine_id)?.lease?.account_switch
  )
    return MACHINE_CODE_OLD;
  const reading = read_account(sql, { machine_id, backend_key: program, account_id });
  if (changing_program && reading.snapshot?.installed && !reading.snapshot.identity) return null;
  if (reading.snapshot?.identity?.status !== 'authenticated')
    return account_not_signed_in(find_account(sql, account_id)?.name ?? FIRST_NAME);
  return null;
}

/**
 * The accounts of a program that a machine can have, the first one first. A sign-in can end without
 * word to the home, so an account that looks signed out is on the list.
 */
export function accounts_on_machine(sql: ReadSql, machine_id: string, program: string): string[] {
  if (!machine_takes_accounts(sql, machine_id)) return [program];
  return [
    ...new Set([program, ...list_accounts(sql, program).map((account) => account.account_id)]),
  ];
}

/**
 * The added accounts of a program that a machine is signed in to, as its last cards say. Some
 * programs never say who is signed in, so only the word "signed out" counts against an account.
 * A machine without the login gives no answer, and that failed read has no `read_at`.
 */
export function signed_in_accounts(sql: ReadSql, machine_id: string, program: string): string[] {
  const signed_in = new Set(
    list_readings(sql, { program })
      .filter(
        (row) =>
          row.machine_id === machine_id &&
          row.card.read_at !== null &&
          row.snapshot?.identity?.status !== 'unauthenticated',
      )
      .map((row) => row.account_id),
  );
  return list_accounts(sql, program)
    .map((account) => account.account_id)
    .filter((id) => id !== program && signed_in.has(id));
}

/**
 * Why work cannot move to a machine with its account, or null. A start finds a missing login only
 * after the move, when the work already left its machine.
 */
export function account_refusal_for_move(
  sql: ReadSql,
  named: { program: string; account_id: string; machine_id: string },
): string | null {
  const { program, machine_id } = named;
  const start = account_for_start(sql, named);
  const refusal =
    'refusal' in start
      ? start.refusal
      : uses_home_sign_ins(sql, machine_id) ||
          start.account_id === program ||
          signed_in_accounts(sql, machine_id, program).includes(start.account_id)
        ? null
        : account_not_signed_in(find_account(sql, start.account_id)!.name);
  return refusal?.replace('this machine', () => read_machine(sql, machine_id).name) ?? null;
}

/** Every program has its first account: the login of today. Safe to run again. */
export function add_first_accounts(tx: TransactionSql, now: number): void {
  for (const { driver_kind } of BUILT_IN_MANIFESTS)
    tx.run(
      `INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
       SELECT ?,?,?,?,?,1,? WHERE NOT EXISTS (SELECT 1 FROM agent_accounts WHERE account_id=?)`,
      [driver_kind, driver_kind, FIRST_NAME, ...OWNER, now, driver_kind],
    );
}
function check_name(sql: ReadSql, program: string, name: string, account_id: string | null): void {
  if (name.length > NAME_MAX_CHARS || !NAME.test(name))
    fail(
      `A name of an account has letters, digits, spaces and hyphens, and at most ${NAME_MAX_CHARS} characters.`,
    );
  // SQLite compares only the letters a to z without their case.
  const same = (other: AgentAccount) => other.name.toLowerCase() === name.toLowerCase();
  if (list_accounts(sql, program).some((other) => other.account_id !== account_id && same(other)))
    fail('Another account has this name.');
  const id = name.toLowerCase();
  if (id !== account_id && (id === program || find_account(sql, id) !== undefined))
    fail('This name is the ID of another account. Choose another name.');
}
export function add_account(
  tx: TransactionSql,
  { program, name, now }: { program: string; name: string; now: number },
): AgentAccount {
  const driver = built_in_driver_of(program);
  if (driver === undefined) fail('This agent does not exist.', { program });
  if (driver!.manifest.accounts !== 'several')
    fail(`${driver!.client.label} can have one account only.`);
  check_name(tx, program, name, null);
  const account_id = newId('acc');
  tx.run(
    `INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
     VALUES (?,?,?,?,?,0,?)`,
    [account_id, program, name, ...OWNER, now],
  );
  return find_account(tx, account_id)!;
}
export function change_account(
  tx: TransactionSql,
  account_id: string,
  change: { name: string } | { is_default: true },
): AgentAccount {
  const account = find_account(tx, account_id);
  if (account === undefined || account.removed_at !== null)
    throw new PlannerError('not_found', 'This account does not exist.', { account_id });
  if (built_in_driver_of(account.program)?.manifest.accounts_from)
    throw new PlannerError('validation', 'Rename this account on its local program.');
  if ('name' in change) {
    check_name(tx, account.program, change.name, account_id);
    tx.run('UPDATE agent_accounts SET name=? WHERE account_id=?', [change.name, account_id]);
  } else {
    // Two statements: the index refuses two defaults, also in the middle of one update.
    tx.run(
      `UPDATE agent_accounts SET is_default=0
       WHERE backend_key=? AND owner_kind=? AND owner_id=? AND is_default=1`,
      [account.program, ...OWNER],
    );
    tx.run('UPDATE agent_accounts SET is_default=1 WHERE account_id=?', [account_id]);
  }
  return find_account(tx, account_id)!;
}
