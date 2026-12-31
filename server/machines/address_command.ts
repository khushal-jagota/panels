import { every_form, INSTALLED_NAMES } from '../installation/names.ts';

/**
 * One line that a person copies to a joined machine, to give it the new address of this home. It
 * holds no secret, and the machine checks the address before it saves it. Each update moves the
 * Linux machine code to a new folder, so the line reads that folder from the start file. A Mac that did not
 * update yet has its program in an earlier folder.
 */
export function server_address_command(platform: string, home_address: string): string {
  const mac_folders = every_form(INSTALLED_NAMES.mac_joined_machine_program_folder)
    .map((folder) => `"${folder}"`)
    .join(' ');
  const names = every_form(INSTALLED_NAMES.linux_joined_machine_service).join(' ');
  const program =
    platform === 'linux'
      ? `$(for name in ${names}; do unit="$HOME/.config/systemd/user/$name"; [ -f "$unit" ] && sed -n 's/^Environment="PLAN_APP_ROOT=\\(.*\\)"$/\\1/p' "$unit"; done)/bin/panels`
      : `$(for folder in ${mac_folders}; do program="$HOME/$folder/bin/panels"; [ -f "$program" ] && echo "$program" && break; done)`;
  return `"${program}" executor server-address --url '${home_address}'`;
}
