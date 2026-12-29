// The names on a person's computer that this app uses. This is a copy of a part of
// server/installation/names.ts, and server/installation/names.test.ts compares the two.
export interface InstalledName {
  /** A new install writes this one. */
  readonly newest: string;
  /** Readers recognize this name before any new installation writes it. */
  readonly future?: string;
  /** An older home or machine can still have one of these. */
  readonly earlier: readonly string[];
}
export const INSTALLED_NAMES = {
  server_account: { newest: 'panels', future: 'regularstaff', earlier: [] },
  mac_home_folder: { newest: 'Library/Application Support/PanelsHome', future: 'Library/Application Support/RegularStaff', earlier: [] },
  linux_joined_machine_folder: { newest: 'panels/executor-typescript', future: 'regular-staff-machine', earlier: [] },
  linux_joined_machine_service: { newest: 'panels-executor-typescript.service', future: 'regular-staff-machine.service', earlier: [] },
  linux_app: { newest: 'regular-staff', earlier: [] },
  linux_home_folder: { newest: '.local/share/panels-home', future: '.local/share/regular-staff-home', earlier: [] },
  home_service: { newest: 'com.panels.home', future: 'com.regularstaff.home', earlier: [] },
  command: { newest: '.local/bin/panels', earlier: [] },
  machine_update_job_prefix: { newest: 'panels-machine-update-', earlier: [] },
  mac_joined_machine_data_folder: { newest: 'Library/Application Support/Panels/executor-typescript', future: 'Library/Application Support/RegularStaffMachine', earlier: [] },
  mac_joined_machine_program_folder: { newest: 'Deployments/PanelsExecutorTypeScript', earlier: [] },
  mac_joined_machine_app: { newest: 'Panels TypeScript.app', earlier: [] },
  mac_joined_machine_job: { newest: 'com.panels.executor.typescript', future: 'com.regularstaff.machine', earlier: [] },
  installer_hidden_folder_prefix: { newest: '.panels-home-admission-', earlier: [] },
  app_no_address_yet_file: { newest: 'no-address-yet.json', earlier: [] },
  app_temporary_folder_prefix: { newest: 'panels-this-mac-', earlier: [] },
} satisfies Record<string, InstalledName>;
export const every_form = (name: InstalledName): string[] => [name.newest, ...name.earlier, ...(name.future ? [name.future] : [])];
