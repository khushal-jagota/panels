/**
 * The names that an install, a join or an update writes on a person's computer, and that other code
 * must find again. A home keeps the names that it was made with, so a writer takes `newest` and a
 * reader accepts `earlier` and `future` too.
 *
 * `desktop/src/installation_names.ts` and `scripts/panels_install.py` hold copies of the names that
 * they use, `scripts/panels_server_setup.sh` holds the server names, and `scripts/panels_keep_running.sh` holds two.
 * `names.test.ts` compares them.
 */
export interface InstalledName {
  readonly newest: string;
  /** Readers recognize this name before any new installation writes it. */
  readonly future?: string;
  readonly earlier: readonly string[];
}
export const INSTALLED_NAMES = {
  server_account: { newest: 'panels', future: 'regularstaff', earlier: [] },
  // Below the account's home folder, unless a line says something else.
  mac_home_folder: {
    newest: 'Library/Application Support/PanelsHome',
    future: 'Library/Application Support/RegularStaff',
    earlier: [],
  },
  linux_home_folder: {
    newest: '.local/share/panels-home',
    future: '.local/share/regular-staff-home',
    earlier: [],
  },
  home_service: { newest: 'com.panels.home', future: 'com.regularstaff.home', earlier: [] },
  command: { newest: '.local/bin/panels', earlier: [] },
  staff_command: { newest: '.local/bin/staff', earlier: [] },
  linux_home_update_service_prefix: { newest: 'panels-home-update-', earlier: [] },
  machine_update_job_prefix: { newest: 'panels-machine-update-', earlier: [] },
  mac_joined_machine_data_folder: {
    newest: 'Library/Application Support/Panels/executor-typescript',
    future: 'Library/Application Support/RegularStaffMachine',
    earlier: [],
  },
  mac_joined_machine_program_folder: {
    newest: 'Deployments/PanelsExecutorTypeScript',
    earlier: [],
  },
  /** In `Applications`. */
  mac_joined_machine_app: { newest: 'Panels TypeScript.app', earlier: [] },
  mac_joined_machine_job: {
    newest: 'com.panels.executor.typescript',
    future: 'com.regularstaff.machine',
    earlier: [],
  },
  /** The bundle identifier of the desktop app. Login Items shows the name of this app. */
  mac_app_identifier: { newest: 'com.khushaljagota.panels.desktop', earlier: [] },
  /** The package, executable, icon, desktop entry and AppArmor profile share this name. */
  linux_app: { newest: 'regular-staff', earlier: [] },
  linux_app_title: { newest: 'Regular Staff', earlier: [] },
  linux_app_launcher: { newest: 'start', earlier: [] },
  /** Below `XDG_DATA_HOME`, or `.local/share`. */
  linux_joined_machine_folder: {
    newest: 'panels/executor-typescript',
    future: 'regular-staff-machine',
    earlier: [],
  },
  linux_joined_machine_service: {
    newest: 'panels-executor-typescript.service',
    future: 'regular-staff-machine.service',
    earlier: [],
  },
  /** In the user's crontab, before the path of the unit file. */
  linux_comeback_line_mark: {
    newest: '# Regular Staff starts the service manager again for ',
    earlier: [],
  },
  /** In `/etc/cron.d`, before the number of the user. */
  linux_comeback_file_prefix: { newest: 'regular-staff-', earlier: [] },
  /** In `/etc/systemd/system/user@<uid>.service.d`. */
  linux_protection_file: { newest: 'regular-staff.conf', earlier: [] },
  /** On a computer that the home sets up in a cloud. */
  cloud_computer_folder: { newest: '.regular-staff', earlier: [] },
  /** Beside the home's folder. */
  installer_hidden_folder_prefix: { newest: '.panels-home-admission-', earlier: [] },
  /** After the name of the home's folder: a removal that must go on to its end. */
  home_removing_suffix: { newest: '.removing', earlier: [] },
  /** After the name of the home's folder: only the program and the list are left. */
  home_removed_suffix: { newest: '.removed', earlier: [] },
  /** In the home's folder, from the start of its removal. */
  home_removal_list: { newest: 'home-removal.json', earlier: [] },
  /** In the data folder of the app, until its first address. */
  app_no_address_yet_file: { newest: 'no-address-yet.json', earlier: [] },
  /** In the memory's folder of the home. An update writes it, and a later version reads it. */
  memory_packed_programs_folder: { newest: 'packed-programs', earlier: [] },
  // In the temporary folder of the system.
  app_temporary_folder_prefix: { newest: 'panels-this-mac-', earlier: [] },
  command_temporary_folder_prefix: { newest: 'panels-install-', earlier: [] },
} satisfies Record<string, InstalledName>;
/** Every form that a reader must find, with the newest first. */
export const every_form = (name: InstalledName): string[] => [
  name.newest,
  ...name.earlier,
  ...(name.future ? [name.future] : []),
];
