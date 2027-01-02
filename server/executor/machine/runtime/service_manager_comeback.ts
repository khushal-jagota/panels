/**
 * On Linux the machine code and the home run under the service manager of their user, and nothing
 * starts that manager again when it ends. The computer's cron runs outside it, so one line in the
 * user's crontab does. launchd belongs to the system on a Mac, so a Mac needs none of this.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { constants, homedir, userInfo } from 'node:os';
import { shell_quote } from '../../../conversation/worker_unit/logic.ts';
import { flock } from '../../../core/locks/flock.ts';
import { every_form, INSTALLED_NAMES } from '../../../installation/names.ts';
import { installed_machine_service } from './machine_service.ts';

/** A person can install cron later, or replace the whole crontab. */
const CHECK_SECONDS = 3600;
const COMMAND_TIMEOUT_MS = 10_000;
/** The machine code stands still for this time. */
const LOCK_TIMEOUT_MS = 3_000;
const MARK = INSTALLED_NAMES.linux_comeback_line_mark;

/**
 * scripts/regular_staff_keep_running.sh leaves the same work to root, which also helps while the user is
 * logged in: logind then ignores the change of lingering.
 *
 * Only a manager that ended while lingering is on needs help: without lingering it ends at each
 * logout. systemd 257 starts it only when lingering goes off and on, and a half-done change must
 * not leave lingering off. The lock keeps the lines of a home and a joined machine apart.
 */
export function comeback_line(unit: string, { username, uid }: { username: string; uid: number }) {
  const wanted = [unit, `/var/lib/systemd/linger/${username}`]
    .map((path) => `test -e ${shell_quote(path)}`)
    .join(' && ');
  const root_does_it = every_form(INSTALLED_NAMES.linux_comeback_file_prefix)
    .map((prefix) => `test ! -e /etc/cron.d/${prefix}${uid}`)
    .join(' && ');
  const command =
    `${root_does_it} && ${wanted} && ( flock -n 9 || exit; case $(systemctl show --property=ActiveState --value user@${uid}.service) in ` +
    `inactive|failed) loginctl disable-linger ${uid} && ` +
    `until loginctl enable-linger ${uid}; do sleep 1; done;; esac ) 9<"$HOME" >/dev/null 2>&1`;
  // cron reads a plain % as the end of the command.
  return '* * * * * ' + `${command} ${MARK.newest}${unit}`.replaceAll('%', '\\%');
}
export function crontab_with(crontab: string, unit: string, line: string | null): string {
  const endings = every_form(MARK).map((mark) => (mark + unit).replaceAll('%', '\\%'));
  const lines = crontab.split('\n');
  const others = lines.filter((other) => !endings.some((ending) => other.endsWith(ending)));
  if (line === null ? others.length === lines.length : lines.includes(line)) return crontab;
  while (others.at(-1) === '') others.pop();
  if (line !== null) others.push(line);
  return others.map((other) => other + '\n').join('');
}
function crontab(argument: '-l' | '-', input?: string) {
  const result = spawnSync('crontab', [argument], {
    encoding: 'utf8',
    input,
    timeout: COMMAND_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return result;
}
/** An unreadable crontab stays as it is, because a write replaces all its lines. */
function write_line(unit: string, line: string | null): void {
  // A home and a joined machine start at the same moment, and each one writes the whole crontab.
  const lock = openSync(homedir(), 'r');
  try {
    const until = performance.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      const failure = flock(lock, 'try-exclusive');
      if (failure === 0) break;
      if (failure !== constants.errno.EAGAIN) throw new Error(`flock failed: errno ${failure}`);
      if (performance.now() >= until) throw new Error('Another program holds the crontab.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    replace_line(unit, line);
  } finally {
    closeSync(lock);
  }
}
function replace_line(unit: string, line: string | null): void {
  const read = crontab('-l');
  if (read.status !== 0 && !/^no crontab for /m.test(read.stderr))
    throw new Error(`crontab -l: ${read.stderr.trim()}`);
  const before = read.status === 0 ? read.stdout : '';
  const after = crontab_with(before, unit, line);
  if (after === before) return;
  const written = crontab('-', after);
  if (written.status !== 0) throw new Error(`crontab: ${written.stderr.trim()}`);
}
/** False when nobody knows that the line is gone. */
export function remove_service_manager_comeback(unit: string): boolean {
  try {
    write_line(unit, null);
    return true;
  } catch (error) {
    // Without cron there is no line.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    // Without its unit file the line does nothing.
    console.error('The crontab line of Regular Staff stays:', error);
    return false;
  }
}
/** The trial of an update needs this too: once it is confirmed, the same process stays. */
export async function keep_service_manager_comeback(
  root: string,
  runtime: string,
  args: string[],
): Promise<void> {
  if (process.platform !== 'linux') return;
  try {
    const service = await installed_machine_service(root, runtime, args);
    if (service === null) return;
    const line = comeback_line(service.path, userInfo());
    let last_failure: string | undefined;
    const check = () => {
      try {
        write_line(service.path, line);
        last_failure = undefined;
      } catch (error) {
        const failure = String(error);
        if (failure !== last_failure)
          console.error('Nothing starts the service manager again if it ends:', failure);
        last_failure = failure;
      }
    };
    check();
    setInterval(check, CHECK_SECONDS * 1000).unref();
  } catch (error) {
    console.error('Nothing starts the service manager again if it ends:', error);
  }
}
