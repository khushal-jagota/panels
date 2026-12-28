// The names on a person's computer that this app uses. This is a copy of a part of
// server/installation/names.ts, and server/installation/names.test.ts compares the two.
export interface InstalledName {
  /** A new install writes this one. */
  readonly newest: string;
  /** An older home or machine can still have one of these. */
  readonly earlier: readonly string[];
}
export const INSTALLED_NAMES = {
  mac_home_folder: { newest: 'Library/Application Support/PanelsHome', earlier: [] },
  linux_joined_machine_folder: { newest: 'panels/executor-typescript', earlier: [] },
  linux_joined_machine_service: { newest: 'panels-executor-typescript.service', earlier: [] },
  linux_app_launcher: { newest: 'start', earlier: [] },
  linux_app_data: { newest: '.local/share/regular-staff', earlier: [] },
  linux_app_versions: { newest: 'versions', earlier: [] },
  linux_app_link: { newest: 'current', earlier: [] },
  linux_app_state: { newest: 'update.json', earlier: [] },
  linux_app_release: { newest: 'release.json', earlier: [] },
  linux_app_staging: { newest: '.installing', earlier: [] },
  linux_app_archive: { newest: 'regular-staff.tar.gz', earlier: [] },
  linux_app_list: { newest: 'latest-linux.yml', earlier: [] },
  linux_app_list_signature: { newest: 'latest-linux.yml.sig', earlier: [] },
  linux_app: { newest: 'regular-staff', earlier: [] },
  linux_home_folder: { newest: '.local/share/panels-home', earlier: [] },
  home_service: { newest: 'com.panels.home', earlier: [] },
  command: { newest: '.local/bin/panels', earlier: [] },
  machine_update_job_prefix: { newest: 'panels-machine-update-', earlier: [] },
  mac_joined_machine_data_folder: { newest: 'Library/Application Support/Panels/executor-typescript', earlier: [] },
  mac_joined_machine_program_folder: { newest: 'Deployments/PanelsExecutorTypeScript', earlier: [] },
  mac_joined_machine_app: { newest: 'Panels TypeScript.app', earlier: [] },
  mac_joined_machine_job: { newest: 'com.panels.executor.typescript', earlier: [] },
  installer_hidden_folder_prefix: { newest: '.panels-home-admission-', earlier: [] },
  app_no_address_yet_file: { newest: 'no-address-yet.json', earlier: [] },
  app_temporary_folder_prefix: { newest: 'panels-this-mac-', earlier: [] },
} satisfies Record<string, InstalledName>;
