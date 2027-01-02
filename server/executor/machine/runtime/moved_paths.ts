/** The paths and logins of a folder that moved, in the files of the machine code and of its agents. */
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { basename, join, relative } from 'node:path';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import {
  change_checkouts,
  change_links,
  change_notes,
  change_program_files,
  change_text_file,
  with_exact_paths,
  json_files,
  type ChangedPaths,
  type NameChange,
} from '../../../installation/saved_paths.ts';
import { plist_environment, unit_environment } from '../../../installation/service_definition.ts';
import { account_folders, LOGIN_FOLDERS, SAVED_SESSIONS } from '../login_folders/index.ts';

const HOMES = BUILT_IN_DRIVERS.flatMap(({ manifest: { home }, ...driver }) =>
  home ? [{ kind: String(driver.driver_kind), home, saved_paths: driver.saved_paths }] : [],
);
const PROGRAMS = (
  await Promise.all(HOMES.map(async (of) => ({ ...of, saved: await of.saved_paths?.() })))
).flatMap(({ saved, ...of }) => (saved ? [{ ...of, saved }] : []));
const first_login = (account_home: string, { default_path }: (typeof HOMES)[number]['home']) =>
  join(account_home, default_path.slice('~/'.length));

/** What the start files of the machine code set for each agent program, for example its login folder. */
export function settings_in(
  start_files: readonly string[],
  account_home: string,
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const text of start_files) {
    const values = text.includes('<plist')
      ? plist_environment(text)
      : unit_environment(text, account_home);
    for (const { home } of HOMES) {
      const name = home.environment_name;
      if (values[name]) found.set(name, (found.get(name) ?? new Set()).add(values[name]));
    }
  }
  return found;
}
type Step = (what: string, change: () => unknown) => void;
/** Both names lead to the folder, so one place that cannot change now does not stop the others. */
export const each_apart =
  (report: (what: string, error: unknown) => void): Step =>
  (what, change) => {
    try {
      change();
    } catch (error) {
      report(what, error);
    }
  };
/** The paths that the machine code, its agents and their programs saved. */
export function change_machine_paths(
  roots: readonly string[],
  account_home: string,
  changes: readonly NameChange[],
  programs: ChangedPaths,
  step: Step,
  settings: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  /** The folders of the first login: the usual one, and one that a start file names. */
  const first_logins = (home: (typeof HOMES)[number]['home']) => [
    first_login(account_home, home),
    ...[...(settings.get(home.environment_name) ?? [])].map((path) =>
      with_exact_paths(path, changes),
    ),
  ];
  const accounts = roots
    .flatMap((root) =>
      [LOGIN_FOLDERS, SAVED_SESSIONS].flatMap((name) => account_folders(join(root, name))),
    )
    .filter(({ is_link }) => !is_link);
  for (const root of roots) {
    step('the files of the machine code', () => {
      // An update of the machine code writes its own records in `updates`, also the way back.
      for (const path of json_files(root)) change_text_file(path, changes);
    });
    step('the checkouts of the Tickets', () =>
      change_checkouts(join(root, 'artifacts/tickets'), changes),
    );
    step('the notes', () => {
      for (const name of ['chief', 'managers']) change_notes(join(root, name), changes);
    });
  }
  step('the skills', () => {
    const folders = HOMES.map(({ home }) =>
      join(first_login(account_home, home), home.skills.directory),
    );
    for (const folder of new Set([...folders, join(account_home, '.agents/skills')]))
      change_links(folder, changes);
    for (const { folder } of accounts) change_links(folder, changes, 1);
  });
  step('the settings of the agent programs', () =>
    change_program_files(
      account_home,
      PROGRAMS.flatMap(({ saved, home }) => [
        ...saved.account_files,
        // With a folder of its own, the program keeps this file there.
        ...first_logins(home)
          .slice(1)
          .flatMap((login) =>
            saved.account_files.map((file) => relative(account_home, join(login, basename(file)))),
          ),
      ]),
      changes,
      programs,
    ),
  );
  for (const { kind, home, saved } of PROGRAMS)
    for (const login of [
      ...first_logins(home),
      ...accounts.filter(({ program }) => program === kind).map(({ folder }) => folder),
    ])
      step(saved.in_login.what, () => saved.in_login.change(login, changes));
}

// --- The keychain of a Mac -------------------------------------------------------------------

function entry_changes(root: string, move: NameChange): NameChange[] {
  return account_folders(join(root, LOGIN_FOLDERS)).flatMap(({ program, folder }) => {
    const names = PROGRAMS.find(({ kind }) => kind === program)?.saved.keychain_entries;
    const now = names?.(with_exact_paths(folder, [move])) ?? [];
    // A machine beside the home keeps its folder. An entry with one name would be its own copy, and go.
    return (names?.(folder) ?? [])
      .map((from, index) => ({ from, to: now[index]! }))
      .filter(({ from, to }) => from !== to);
  });
}
type KeychainWay = 'stay' | 'copy';
/**
 * The one place that chooses what happens to the login of an added account on a Mac, whose entry in
 * the keychain has the path of its folder in its name.
 * - `stay`: nothing reads or changes the entry. The person signs in to that account once again.
 * - `copy`: the entry gets a copy under its new name, and the old one goes when all works. If no
 *   copy is possible, for example in a locked keychain, it is as with `stay`.
 */
export const KEYCHAIN_LOGINS: KeychainWay = 'copy';
/** `security -i` cuts a longer line. */
const MAX_KEYCHAIN_LINE_BYTES = 4000;
/** `security` made these entries, so it reads them without a question. The login is in no file. */
const security = (args: readonly string[], input?: string) =>
  spawnSync('/usr/bin/security', args, { encoding: 'utf8', input, timeout: 15_000 });

const read_entry = (name: string): string | null => {
  const found = security(['find-generic-password', '-a', userInfo().username, '-s', name, '-w']);
  return found.status === 0 ? found.stdout.replace(/\n$/, '') : null;
};
function copy_entry({ from, to }: NameChange): boolean {
  const login = read_entry(from);
  if (login === null) return false;
  // On standard input, because every program of the account can read an argument.
  const secret = Buffer.from(login).toString('hex');
  const line = `add-generic-password -U -a "${userInfo().username}" -s "${to}" -X "${secret}"\n`;
  if (Buffer.byteLength(line) <= MAX_KEYCHAIN_LINE_BYTES) {
    security(['-i'], line);
    if (read_entry(to) === login) return true;
    remove_entry(to);
  }
  console.error('The login of an added account was not copied. It must sign in again.');
  return false;
}
const remove_entry = (name: string) =>
  security(['delete-generic-password', '-a', userInfo().username, '-s', name]);

/**
 * The entries to copy, with the folders at their old place. Write them down before the copy: the
 * way back knows a copy only from there.
 */
export const keychain_logins_to_copy = (
  root: string,
  move: NameChange,
  way: KeychainWay = KEYCHAIN_LOGINS,
): NameChange[] =>
  way === 'stay' ? [] : entry_changes(root, move).filter(({ from }) => read_entry(from) !== null);
export function copy_keychain_logins(entries: readonly NameChange[]): void {
  for (const entry of entries) copy_entry(entry);
}
/** An entry without a copy stays. */
export function remove_copied_keychain_logins(entries: readonly NameChange[]): void {
  for (const { from, to } of entries) if (read_entry(to) !== null) remove_entry(from);
}
/**
 * An agent can have a newer login since the copy, and then the old one does not work any more. An
 * entry can be without a copy, after a stop before it.
 */
export function return_keychain_logins(entries: readonly NameChange[]): void {
  for (const { from, to } of entries) {
    const now = read_entry(to);
    if (now === null) continue;
    if (now === read_entry(from) || copy_entry({ from: to, to: from })) remove_entry(to);
  }
}
