/**
 * The files from which the operating system starts the home. An update writes them again from the
 * new release's description, and a return to the previous release puts the old files back.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { is_record } from '../../../core/records.ts';
import { plist } from '../../../executor/machine/platform.ts';
import {
  has_private_tmp,
  home_job_file,
  home_jobs,
  home_units,
  addition_with_newest_names,
  environment_lines_with_both_names,
  names_mac_app,
  unit_directory,
  unit_works_in,
} from '../../../installation/service_definition.ts';
import type { ServiceSystem } from '../../../installation/service_definition.ts';
import {
  missing,
  read_record_json,
  replace_existing_json,
  replace_existing_text,
} from '../attempts.ts';
import type { DarwinHomeJob } from '../darwin/contracts.ts';
import { assert_installer_path, installer_attempt_id } from './configuration.ts';

interface ServiceFile {
  readonly path: string;
  readonly content: string;
}
export interface InstalledHome {
  readonly system: ServiceSystem;
  readonly account_home: string;
  readonly root: string;
  /** The systemd unit or the launchd target that runs the home. */
  readonly service_unit: string;
  readonly data_directory: string;
  readonly attempt_id: string;
  /** Mac only: launchd job files are XML, and `plutil` reads them. */
  readonly read_job: (path: string) => Promise<DarwinHomeJob>;
}
const saved_path = (data_directory: string, attempt_id: string) =>
  join(
    data_directory,
    'update-installer-' + installer_attempt_id(attempt_id),
    'service-files.json',
  );

function installed_text(path: string): string | null {
  assert_installer_path(path);
  try {
    if (!lstatSync(path).isFile()) return null;
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
/** The files that a person put beside a unit. */
function additions(unit: string): string[] {
  try {
    return readdirSync(unit + '.d')
      .filter((name) => name.endsWith('.conf'))
      .map((name) => join(unit + '.d', name));
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}
/** The installed files that differ from the description. A home without a file keeps none. */
async function corrections(
  home: InstalledHome,
): Promise<{ previous: ServiceFile; corrected: string }[]> {
  const { system, account_home, root } = home;
  const found: { previous: ServiceFile; corrected: string }[] = [];
  if (system === 'linux') {
    const service = home.service_unit.replace(/\.service$/, '');
    for (const name of Object.keys(home_units(root, service, []))) {
      const path = join(unit_directory(account_home), name),
        content = installed_text(path);
      if (content === null) {
        if (name === home.service_unit) console.error(`The update found no service file: ${path}`);
        continue;
      }
      // A timer names no home. Its service does.
      const owner = path.replace(/\.timer$/, '.service');
      if (!unit_works_in(installed_text(owner) ?? '', root, account_home)) {
        console.error(`The update left ${name} as it is, because it does not name this home.`);
        continue;
      }
      const corrected = home_units(
        root,
        service,
        environment_lines_with_both_names(content, account_home),
        has_private_tmp(content),
      )[name]!;
      if (corrected !== content) found.push({ previous: { path, content }, corrected });
      for (const addition of additions(path)) {
        const written = installed_text(addition);
        const renamed = written && addition_with_newest_names(written);
        if (renamed && renamed !== written)
          found.push({ previous: { path: addition, content: written }, corrected: renamed });
      }
    }
    return found;
  }
  const label = basename(home.service_unit);
  let names_app = false;
  // The job of the home comes first, and the other jobs get its form.
  for (const name of Object.keys(home_jobs(root, label, {}))) {
    const path = home_job_file(root, name),
      content = installed_text(path);
    if (content === null) continue;
    const installed = await home.read_job(path);
    if (name === label) names_app = names_mac_app(installed);
    const job = home_jobs(root, label, installed.EnvironmentVariables, names_app)[name]!;
    if (!isDeepStrictEqual(installed, job))
      found.push({ previous: { path, content }, corrected: plist(job) });
  }
  return found;
}
/** The new release runs this while the home is stopped. The old files are safe on disk first. */
export async function correct_service_files(home: InstalledHome): Promise<void> {
  const found = await corrections(home);
  if (!found.length) return;
  const saved = saved_path(home.data_directory, home.attempt_id);
  assert_installer_path(saved);
  replace_existing_json(saved, { files: found.map(({ previous }) => previous) });
  for (const { previous, corrected } of found) replace_existing_text(previous.path, corrected);
}
/** Safe to repeat. The service manager reads the files again before the previous app starts. */
export function restore_service_files(data_directory: string, attempt_id: string): void {
  const saved = saved_path(data_directory, attempt_id);
  assert_installer_path(saved);
  let record: unknown;
  try {
    record = read_record_json(saved);
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  const files: unknown = is_record(record) ? record.files : undefined;
  if (
    !Array.isArray(files) ||
    !files.every(
      (file): file is ServiceFile =>
        is_record(file) && typeof file.path === 'string' && typeof file.content === 'string',
    )
  )
    throw new Error('The saved service files are not valid');
  for (const { path, content } of files) {
    assert_installer_path(path);
    if (installed_text(path) !== content) replace_existing_text(path, content);
  }
}
