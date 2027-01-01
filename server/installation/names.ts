/**
 * The names that an install, a join or an update writes on a person's computer, and that other code
 * must find again. A home keeps the names that it was made with, so a writer takes `newest` and a
 * reader accepts `earlier` too.
 * An update moves the service, the program and the app of a joined machine to `newest`. On Linux, one
 * that works for a home in a folder of a person's choice waits for the move of that home.
 *
 * `desktop/src/installation_names.ts` and `scripts/regular_staff_install.py` hold copies of the names that
 * they use, `scripts/regular_staff_server_setup.sh` holds the server names, and `scripts/regular_staff_keep_running.sh` holds two.
 * `names.test.ts` compares them.
 */
export interface InstalledName {
  readonly newest: string;
  readonly earlier: readonly string[];
}
export const INSTALLED_NAMES = {
  server_account: { newest: 'regularstaff', earlier: ['panels'] },
  // Below the account's home folder, unless a line says something else.
  mac_home_folder: {
    newest: 'Library/Application Support/RegularStaff',
    earlier: ['Library/Application Support/PanelsHome'],
  },
  linux_home_folder: {
    newest: '.local/share/regular-staff-home',
    earlier: ['.local/share/panels-home'],
  },
  home_service: { newest: 'com.regularstaff.home', earlier: ['com.panels.home'] },
  /** It moves a home from the earlier names to the newest ones, and then it goes. */
  home_move_service: { newest: 'com.regularstaff.home-move', earlier: [] },
  command: { newest: '.local/bin/panels', earlier: [] },
  staff_command: { newest: '.local/bin/staff', earlier: [] },
  linux_home_update_service_prefix: { newest: 'panels-home-update-', earlier: [] },
  machine_update_job_prefix: { newest: 'panels-machine-update-', earlier: [] },
  mac_joined_machine_data_folder: {
    newest: 'Library/Application Support/RegularStaffMachine',
    earlier: ['Library/Application Support/Panels/executor-typescript'],
  },
  mac_joined_machine_program_folder: {
    newest: 'Library/Application Support/RegularStaffMachineProgram',
    earlier: ['Deployments/PanelsExecutorTypeScript'],
  },
  /** In `Applications`. */
  mac_joined_machine_app: {
    newest: 'Regular Staff Computer.app',
    earlier: ['Panels TypeScript.app'],
  },
  mac_joined_machine_job: {
    newest: 'com.regularstaff.machine',
    earlier: ['com.panels.executor.typescript'],
  },
  /** The bundle identifier of that app. macOS keeps a person's permissions under it. */
  mac_joined_machine_app_identifier: {
    newest: 'com.regularstaff.machine.app',
    earlier: ['com.panels.executor.typescript.app'],
  },
  /** The bundle identifier of the Messages helper. macOS keeps a person's permissions under it. */
  mac_messages_helper_identifier: {
    newest: 'com.regularstaff.messages-helper',
    earlier: ['com.panels.messages-helper'],
  },
  /** The bundle identifier of the desktop app. Login Items shows the name of this app. */
  mac_app_identifier: {
    newest: 'com.regularstaff.desktop',
    earlier: ['com.khushaljagota.panels.desktop'],
  },
  mac_app_data: {
    newest: 'Library/Application Support/Regular Staff',
    earlier: ['Library/Application Support/Panels'],
  },
  linux_app_data: { newest: '.local/share/regular-staff', earlier: [] },
  linux_app_versions: { newest: 'versions', earlier: [] },
  linux_app_link: { newest: 'current', earlier: [] },
  linux_app_state: { newest: 'update.json', earlier: [] },
  linux_app_release: { newest: 'release.json', earlier: [] },
  linux_app_staging: { newest: '.installing', earlier: [] },
  linux_app_archive: { newest: 'regular-staff.tar.gz', earlier: [] },
  linux_app_list: { newest: 'latest-linux.yml', earlier: [] },
  /** The package, executable, icon, desktop entry and AppArmor profile share this name. */
  linux_app: { newest: 'regular-staff', earlier: [] },
  linux_app_title: { newest: 'Regular Staff', earlier: [] },
  linux_app_launcher: { newest: 'start', earlier: [] },
  /** Below `XDG_DATA_HOME`, or `.local/share`. */
  linux_joined_machine_folder: {
    newest: 'regular-staff-machine',
    earlier: ['panels/executor-typescript'],
  },
  /** Below `.local/share`: the programs of agents that Regular Staff installed in the account. */
  agent_programs_folder: { newest: 'regular-staff-agents', earlier: ['panels'] },
  linux_joined_machine_service: {
    newest: 'regular-staff-machine.service',
    earlier: ['panels-executor-typescript.service'],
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
  app_temporary_folder_prefix: {
    newest: 'regular-staff-this-mac-',
    earlier: ['panels-this-mac-'],
  },
  command_temporary_folder_prefix: { newest: 'panels-install-', earlier: [] },
} satisfies Record<string, InstalledName>;
/** Beside the home, so a person can read the report of a move also if the home does not start. */
export function home_move_folder(root: string): string {
  const { mac_home_folder: mac, linux_home_folder: linux } = INSTALLED_NAMES;
  return (
    [mac, linux].reduce((path, { newest, earlier }) => {
      const old = earlier.find((name) => path.replace(/-\d+$/, '').endsWith('/' + name));
      return old ? path.replace('/' + old, () => '/' + newest) : path;
    }, root) + '.move'
  );
}
/** Every form that a reader must find, with the newest first. */
export const every_form = (name: InstalledName): string[] => [name.newest, ...name.earlier];
