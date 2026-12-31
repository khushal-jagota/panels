import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  executor_link_data_folder,
  executor_link_socket_path,
} from '../../core/http/executor_link.ts';
import { local_server_address } from '../../server_link/logic.ts';
import { driver_environment } from '../../drivers/core/environment.ts';
import type { ShellCommands } from '../../drivers/core/executor.ts';
import { accessSync, constants } from 'node:fs';
import { home_legacy_command_selected, owns_staff } from '../../installation/commands.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';

/** Read the account profile once, before the first lease. Never invoke the selected command. */
export async function shell_commands(
  environment: Readonly<NodeJS.ProcessEnv>,
  server_url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ShellCommands> {
  const unknown = { panels_command: true, staff_command: false };
  const service = environment.PATH?.split(':');
  const root = environment.REGULAR_STAFF_APP_ROOT;
  const home = environment.HOME;
  if (!home || !root || service?.[0] !== join(root, 'bin')) return unknown;
  const children = new OneShotChildren();
  try {
    const shell = environment.SHELL || userInfo().shell;
    if (!shell || !isAbsolute(shell) || !['bash', 'zsh'].includes(basename(shell))) return unknown;
    // Separate missing names from a failed lookup. Never print the account search path to a log.
    const lookup = String.raw`printf '\0%s\0%s\0%s' "$(command -v panels)" "$(command -v staff)" "$PATH"`;
    const child = children.spawn(shell, ['-lc', lookup], {
      env: { ...driver_environment(environment), SHELL: shell },
      cwd: home,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const result = await new Promise<string>((resolve) => {
      let output = '';
      const finish = (result = '') => {
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(finish, 1500);
      child.stdout!.setEncoding('utf8').on('data', (text: string) => {
        if (output.length + text.length > 8192) finish();
        else output += text;
      });
      child.once('error', () => finish());
      child.once('close', (code) => finish(code === 0 ? output : ''));
    });
    const [, panels, staff, login, extra] = result.split('\0');
    if (
      extra !== undefined ||
      !login ||
      panels === undefined ||
      staff === undefined ||
      /[\r\n]/.test(panels + staff + login)
    )
      return unknown;
    const socket = local_server_address(server_url);
    const install = socket && dirname(executor_link_data_folder(socket));
    const local =
      install && executor_link_socket_path(join(install, 'data/planner.db')) === socket
        ? install
        : null;
    const bin = join(root, 'bin');
    if (
      platform !== 'linux' ||
      panels === join(bin, 'panels') ||
      home_legacy_command_selected(home, local, panels)
    )
      return { panels_command: true, staff_command: owns_staff(root, home, local, staff) };

    // A login profile can replace PATH. Keep its tools without letting them shadow our release.
    accessSync(join(bin, 'panels'), constants.X_OK);
    return {
      panels_command: !panels,
      staff_command: owns_staff(root, home, local, staff || join(bin, 'staff')),
      non_login_path: [...new Set([bin, ...login.split(':'), ...service])].join(':'),
    };
  } catch {
    return unknown;
  } finally {
    children.seal();
  }
}
