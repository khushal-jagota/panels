// The facts of a Linux computer that setup needs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { every_form, INSTALLED_NAMES } from '../installation_names';
import type { System } from './system';

/** A home in its usual place, as `scripts/regular_staff_install.py` makes it. */
export const linux: System = {
  root: join(homedir(), INSTALLED_NAMES.linux_home_folder.newest),
  service: INSTALLED_NAMES.home_service.newest,
  homePackage: 'linux_home',
  machinePackage: 'linux_executor',
  joinEntry: 'server/environments/linux_executor/join_main.ts',
  joinPaths: () => [...every_form(INSTALLED_NAMES.linux_joined_machine_folder).map(machineRoot), ...every_form(INSTALLED_NAMES.linux_joined_machine_service).map(unit)],
  hasMachine: () => linux.joinPaths().some(existsSync),
  joinOptions: ({ node, payload }) => ({
    root: machineRoot(), isolated_providers: false,
    ...(node !== join(payload, 'node/bin/node') && { node_executable: node }),
  }),
  supported: () => process.arch === 'x64',
  pathProblem: root => Buffer.byteLength(join(root, 'data/executor-link/server.sock')) >= 108
    ? 'The home folder path is too long. Use an account with a shorter name.' : null,
  notification: { icon: join('/usr/share/icons/hicolor/128x128/apps', INSTALLED_NAMES.linux_app.newest + '.png') },
  tailscale: ['/usr/bin/tailscale', '/usr/local/bin/tailscale'],
  check() {
    if (!linux.supported()) throw new Error('Regular Staff needs a 64-bit Intel or AMD computer.');
    for (const name of ['unzip', 'tar', 'git', 'systemctl', 'loginctl']) {
      if (!existsSync('/usr/bin/' + name)) throw new Error(`Install ${name} with the system package manager, then try again.`);
    }
    if (!existsSync('/run/systemd/system')) throw new Error('Regular Staff needs systemd. Start this computer with systemd and sign in again.');
  },
  port(service, folder) {
    let file: string;
    try { file = readFileSync(unit(service + '.service'), 'utf8'); } catch { return null; }
    const value = (key: string) => file.split('\n').map(line => line.replace(/^Environment="?/, '').replace(/"$/, ''))
      .find(line => line.startsWith(key + '='))?.slice(key.length + 1);
    const port = value('PLAN_PORT');
    return port && /^\d+$/.test(port) && value('PLAN_DB_PATH')?.endsWith(`/${folder}/data/planner.db`) ? port : null;
  },
  off(service) {
    return existsSync(unit(service + '.service')) && !existsSync(unit('default.target.wants/' + service + '.service'));
  },
  canHold(root) {
    const nearby = (folder: string, prefix: string) => existsSync(folder) && readdirSync(folder).some(name => name.startsWith(prefix));
    try {
      return nearby(dirname(root), basename(root)) || nearby(dirname(root), INSTALLED_NAMES.installer_hidden_folder_prefix.newest)
        || every_form(INSTALLED_NAMES.home_service).some(name => nearby(unit(''), name)) || linux.hasMachine() || existsSync(join(homedir(), INSTALLED_NAMES.command.newest));
    } catch { return true; }
  },
  runtime(payload, revision, machine) {
    const manifest = JSON.parse(readFileSync(join(payload, 'manifest.json'), 'utf8'));
    const contract = manifest.runtime_contract;
    const wrong = new Error('This download is not for this computer. Get the Linux version of Regular Staff and try again.');
    if (manifest.app_sha !== revision || contract?.version !== 2 || contract.system !== 'linux' || contract.architecture !== 'x86_64') throw wrong;
    const minimum = contract.minimum_glibc ?? '2.39';
    const version = execFileSync('/usr/bin/getconf', ['GNU_LIBC_VERSION'], { encoding: 'utf8' }).trim().split(' ')[1];
    if (!version || version.localeCompare(minimum, 'en', { numeric: true }) < 0)
      throw new Error(`Regular Staff needs glibc ${minimum} or newer. Update this computer and try again.`);
    const flags = readFileSync('/proc/cpuinfo', 'utf8').split('\n').filter(line => line.startsWith('flags'));
    if (!flags.length || flags.some(line => contract.cpu_features.some((flag: string) => !line.split(/\s+/).includes(flag))))
      throw new Error('The processor is too old for Regular Staff. Use a newer computer with AVX2.');
    const libraries = execFileSync('/sbin/ldconfig', ['-p'], { encoding: 'utf8' });
    for (const library of contract.external_libraries) {
      if (!libraries.includes(library + ' ')) throw new Error(`Install the missing library ${library} with the system package manager, then try again.`);
    }
    for (const program of contract.external_executables) {
      if (!['/usr/local/bin', '/usr/bin', '/bin'].some(folder => existsSync(join(folder, program)))) throw new Error(`Install ${program} with the system package manager, then try again.`);
    }
    const bundled = join(payload, 'node/bin/node');
    if (!machine) {
      if (contract.role && contract.role !== 'home') throw wrong;
      return bundled;
    }
    const marker = JSON.parse(readFileSync(join(payload, 'mac-runtime.json'), 'utf8'));
    if (marker.schema_version !== 1 || marker.platform !== 'linux' || marker.architecture !== 'x86_64'
      || marker.role !== 'executor' || marker.application_revision !== revision) throw wrong;
    // Only the old Linux executor shipped without Node and required node_executable.
    if (existsSync(bundled)) return bundled;
    for (const path of ['/usr/local/bin/node', '/usr/bin/node']) {
      try {
        const node = realpathSync(path);
        const match = /^v22\.(\d+)\.\d+$/.exec(execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim());
        if (match && Number(match[1]) >= 18) return node;
      } catch { continue; }
    }
    throw new Error('Install Node.js 22.18 or a newer 22.x version for all users in /usr/local/bin or /usr/bin, then try again.');
  },
  // The usual temporary folder can be in memory, and a release is too large for that.
  temporaryFolder: () => {
    const cache = process.env.XDG_CACHE_HOME;
    return cache && isAbsolute(cache) ? cache : join(homedir(), '.cache');
  },
};

const unit = (name: string) => join(homedir(), '.config/systemd/user', name);
function machineRoot(folder: string = INSTALLED_NAMES.linux_joined_machine_folder.newest): string {
  const data = process.env.XDG_DATA_HOME;
  return join(data && isAbsolute(data) ? data : join(homedir(), '.local/share'), folder);
}
