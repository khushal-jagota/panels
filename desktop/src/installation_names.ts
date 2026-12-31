// The names on a person's computer that this app uses. This is a copy of a part of
// server/installation/names.ts, and server/installation/names.test.ts compares the two.
export interface InstalledName {
  /** A new install writes this one. */
  readonly newest: string;
  /** An older home or machine can still have one of these. */
  readonly earlier: readonly string[];
}
export const INSTALLED_NAMES = {
  server_account: { newest: 'regularstaff', earlier: ['panels'] },
  mac_home_folder: { newest: 'Library/Application Support/RegularStaff', earlier: ['Library/Application Support/PanelsHome'] },
  linux_joined_machine_folder: { newest: 'regular-staff-machine', earlier: ['panels/executor-typescript'] },
  linux_joined_machine_service: { newest: 'regular-staff-machine.service', earlier: ['panels-executor-typescript.service'] },
  linux_app_launcher: { newest: 'start', earlier: [] },
  mac_app_identifier: { newest: 'com.regularstaff.desktop', earlier: ['com.khushaljagota.panels.desktop'] },
  mac_app_data: { newest: 'Library/Application Support/Regular Staff', earlier: ['Library/Application Support/Panels'] },
  linux_app_data: { newest: '.local/share/regular-staff', earlier: [] },
  linux_app_versions: { newest: 'versions', earlier: [] },
  linux_app_link: { newest: 'current', earlier: [] },
  linux_app_state: { newest: 'update.json', earlier: [] },
  linux_app_release: { newest: 'release.json', earlier: [] },
  linux_app_staging: { newest: '.installing', earlier: [] },
  linux_app_archive: { newest: 'regular-staff.tar.gz', earlier: [] },
  linux_app_list: { newest: 'latest-linux.yml', earlier: [] },
  linux_app: { newest: 'regular-staff', earlier: [] },
  linux_home_folder: { newest: '.local/share/regular-staff-home', earlier: ['.local/share/panels-home'] },
  home_service: { newest: 'com.regularstaff.home', earlier: ['com.panels.home'] },
  home_move_service: { newest: 'com.regularstaff.home-move', earlier: [] },
  command: { newest: '.local/bin/panels', earlier: [] },
  machine_update_job_prefix: { newest: 'panels-machine-update-', earlier: [] },
  mac_joined_machine_data_folder: { newest: 'Library/Application Support/RegularStaffMachine', earlier: ['Library/Application Support/Panels/executor-typescript'] },
  mac_joined_machine_program_folder: { newest: 'Library/Application Support/RegularStaffMachineProgram', earlier: ['Deployments/PanelsExecutorTypeScript'] },
  mac_joined_machine_app: { newest: 'Regular Staff Computer.app', earlier: ['Panels TypeScript.app'] },
  mac_joined_machine_job: { newest: 'com.regularstaff.machine', earlier: ['com.panels.executor.typescript'] },
  installer_hidden_folder_prefix: { newest: '.panels-home-admission-', earlier: [] },
  app_no_address_yet_file: { newest: 'no-address-yet.json', earlier: [] },
  app_temporary_folder_prefix: { newest: 'regular-staff-this-mac-', earlier: ['panels-this-mac-'] },
} satisfies Record<string, InstalledName>;
export const every_form = (name: InstalledName): string[] => [name.newest, ...name.earlier];
