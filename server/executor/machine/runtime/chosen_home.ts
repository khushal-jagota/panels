import { dirname } from 'node:path';
import { executor_link_data_folder } from '../../../core/http/executor_link.ts';
import { local_server_address } from '../../../server_link/logic.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import { usual_server_roots } from '../server_move/logic.ts';

/**
 * True for a joined machine that works for a home of the same account, in a folder that a person
 * chose. That home moves only when the person starts it, and with it go all names of the machine:
 * its service, its data folder and the agent programs of the account. Only Linux has such a pair.
 */
export function waits_for_its_home(
  root: string,
  first_address: string,
  account_home: string,
): boolean {
  if (process.platform !== 'linux') return false;
  const address = local_server_address(new MachineServerLink(root, first_address).current_url);
  if (address === null) return false;
  // A server that moved back to this computer has a number after the name of its folder.
  const home = dirname(executor_link_data_folder(address)).replace(/-\d+$/, '');
  return !usual_server_roots('linux', account_home).includes(home);
}
