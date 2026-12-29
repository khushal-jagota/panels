import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  executor_link_data_folder,
  executor_link_socket_path,
} from '../../core/http/executor_link.ts';
import { local_server_address } from '../../server_link/logic.ts';
import { driver_environment } from '../../drivers/core/environment.ts';
import { owns_staff } from '../../installation/commands.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';

/** Read the account profile once, before the first lease. Never invoke the selected command. */
export async function staff_ready(
  environment: Readonly<NodeJS.ProcessEnv>,
  server_url: string,
): Promise<boolean> {
  const root = environment.PLAN_APP_ROOT;
  const home = environment.HOME;
  if (!home || !root || environment.PATH?.split(':', 1)[0] !== join(root, 'bin')) return false;
  const children = new OneShotChildren();
  try {
    const shell = environment.SHELL || userInfo().shell;
    if (!shell || !isAbsolute(shell) || !['bash', 'zsh'].includes(basename(shell))) return false;
    const child = children.spawn(shell, ['-lc', 'command -v staff'], {
      env: { ...driver_environment(environment), SHELL: shell },
      cwd: home,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const path = await new Promise<string>((resolve) => {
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
      child.once('close', (code) => finish(code === 0 ? output.replace(/\n$/, '') : ''));
    });
    const socket = local_server_address(server_url);
    const install = socket && dirname(executor_link_data_folder(socket));
    const local =
      install && executor_link_socket_path(join(install, 'data/planner.db')) === socket
        ? install
        : null;
    return owns_staff(root, home, local, path);
  } catch {
    return false;
  } finally {
    children.seal();
  }
}
