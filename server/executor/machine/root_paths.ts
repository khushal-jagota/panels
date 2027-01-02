import { credential_path } from '../credential_file.ts';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  absolute_executor_path,
  default_linux_executor_root,
} from '../../environments/linux_executor/logic/paths.ts';
import { every_form, INSTALLED_NAMES } from '../../installation/names.ts';
import { ExecutorValidationError } from '../protocol_errors.ts';

export function darwin_executor_root(home: string): string {
  return join(home, INSTALLED_NAMES.mac_joined_machine_data_folder.newest);
}
export function default_executor_root(home: string, xdg_data_home?: string): string {
  const linux = process.platform === 'linux';
  const usual = linux
    ? default_linux_executor_root(home, xdg_data_home)
    : darwin_executor_root(home);
  const roots = linux
    ? every_form(INSTALLED_NAMES.linux_joined_machine_folder).map((name) =>
        join(xdg_data_home || join(home, '.local/share'), name, 'data'),
      )
    : every_form(INSTALLED_NAMES.mac_joined_machine_data_folder).map((name) => join(home, name));
  // After a move, the earlier name is a link to the newest folder.
  const installed = [
    ...new Set(
      roots.filter((root) => existsSync(credential_path(root))).map((root) => realpathSync(root)),
    ),
  ];
  if (installed.length > 1)
    throw new ExecutorValidationError(
      'Machine folders exist in ' +
        installed.join(' and ') +
        '. Set REGULAR_STAFF_EXECUTOR_ROOT to the folder you want.',
    );
  return installed[0] ?? usual;
}
export function python_executor_root(home: string, xdg_data_home?: string): string {
  if (process.platform === 'linux')
    return join(
      absolute_executor_path(xdg_data_home || join(home, '.local/share')),
      'panels/executor',
    );
  return join(home, 'Library', 'Application Support', 'Panels', 'executor');
}
export function executor_socket_path(root: string): string {
  return join(root, 'run', 'executor.sock');
}
let named_home: ((name: string) => string | undefined) | undefined;
function account_home(name: string): string | undefined {
  if (name.includes('\0')) throw new ExecutorValidationError('embedded null byte');
  if (named_home === undefined) {
    // Only a `~name` path needs native code, so the command line does not load it at each start.
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
    const darwin = process.platform === 'darwin';
    const passwd = koffi.struct({
      pw_name: 'str',
      pw_passwd: 'str',
      pw_uid: 'uint32_t',
      pw_gid: 'uint32_t',
      ...(darwin ? { pw_change: 'int64_t', pw_class: 'str' } : {}),
      pw_gecos: 'str',
      pw_dir: 'str',
      pw_shell: 'str',
      ...(darwin ? { pw_expire: 'int64_t', pw_fields: 'int' } : {}),
    });
    const getpwnam = koffi
      .load(darwin ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6')
      .func('getpwnam', koffi.pointer(passwd), ['str']);
    // Decode static libc storage before any subsequent account lookup can replace it.
    named_home = (username) => {
      const pointer = getpwnam(username);
      return pointer === null ? undefined : (koffi.decode(pointer, passwd).pw_dir as string);
    };
  }
  return named_home(name);
}
export function expand_executor_path(
  value: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (!value.startsWith('~')) return value;
  const slash = value.indexOf('/');
  const username = value.slice(1, slash < 0 ? undefined : slash);
  const home = username ? account_home(username) : (environment.HOME ?? homedir());
  if (home === undefined) throw new Error('Could not determine home directory.');
  return home.replace(/\/+$/, '') + (slash < 0 ? '' : value.slice(slash)) || '/';
}
