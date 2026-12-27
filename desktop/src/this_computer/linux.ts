// The facts of a Linux computer that setup needs.
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { INSTALLED_NAMES } from '../installation_names';
import type { System } from './system';

/** A home in its usual place, as `scripts/panels_install.py` makes it. */
export const linux: System = {
  root: join(homedir(), INSTALLED_NAMES.linux_home_folder.newest),
  service: INSTALLED_NAMES.home_service.newest,
  // The usual temporary folder can be in memory, and a release is too large for that.
  temporaryFolder: () => {
    const cache = process.env.XDG_CACHE_HOME;
    return cache && isAbsolute(cache) ? cache : join(homedir(), '.cache');
  },
};
