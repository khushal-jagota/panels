import { LINUX_EXECUTOR_SERVICE_NAME } from '../environments/linux_executor/configuration.ts';
import { mac_installation_paths } from '../executor/machine/platform.ts';

/**
 * One line that a person copies to a joined machine, to give it the new address of this home. It
 * holds no secret, and the machine checks the address before it saves it. Each update moves the
 * Linux machine code to a new folder, so the line reads that folder from the start file.
 */
export function server_address_command(platform: string, home_address: string): string {
  const program =
    platform === 'linux'
      ? `$(sed -n 's/^Environment="PLAN_APP_ROOT=\\(.*\\)"$/\\1/p' "$HOME/.config/systemd/user/${LINUX_EXECUTOR_SERVICE_NAME}")/bin/panels`
      : `$HOME${mac_installation_paths('/').console}`;
  return `"${program}" executor server-address --url '${home_address}'`;
}
