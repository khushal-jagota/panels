import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { executor_link_socket_path } from '../../../core/http/executor_link.ts';
import { correct_service_files } from '../../../environments/updates/installer/service_files.ts';
import { update_home_command } from '../../../installation/commands.ts';
import { home_command_wrapper } from '../../../installation/logic/home.ts';
import {
  environment_lines,
  home_units,
  joined_machine_unit,
  unit_directory,
} from '../../../installation/service_definition.ts';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'panels-helper-')));
let home = base;
let cgroup = '';
mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  userInfo: () => ({ homedir: home }),
}));
vi.mock('node:fs/promises', async (original) => {
  const files = await original<typeof import('node:fs/promises')>();
  return {
    ...files,
    readFile: (path: string, ...rest: []) =>
      path === '/proc/self/cgroup'
        ? Promise.resolve(`0::${cgroup}\n`)
        : files.readFile(path, ...rest),
  };
});
const service_manager = vi.fn(async (_command: string[]) => '');
vi.mock('../../../environments/release/process.ts', () => ({
  run_release_command: async (command: string[]) => ({
    code: 0,
    stdout: await service_manager(command),
    stderr: '',
  }),
}));
vi.mock('./service_manager_comeback.ts', () => ({ remove_service_manager_comeback: () => true }));
const { start_machine_coordinator } = await import('./machine_service.ts');
const { bridge_machine_service, supervise_machine_service } =
  await import('./machine_service_trial.ts');

/** An account with a home and with machine code that joined, as an earlier version made them. */
async function update_of(
  home_folder: string,
  address?: string,
  label = 'panels-executor-typescript.service',
) {
  home = realpathSync(mkdtempSync(join(base, 'account-')));
  const root = join(home, home_folder);
  const units = unit_directory(home);
  const machine = join(home, '.local/share/panels/executor-typescript/data');
  const updates = join(machine, 'updates');
  const file = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o755 });
  };
  file(join(root, 'app/bin/panels'), '#!/bin/sh\necho works "$@"\n');
  file(join(root, 'data/planner.db'), '');
  const server_url = address ?? executor_link_socket_path(join(root, 'data/planner.db'));
  file(
    join(machine, 'server-link.json'),
    JSON.stringify({ server_id: 's', highest_move_number: 1, server_url }),
  );
  const old_settings = (environment: Record<string, string>) =>
    environment_lines(environment).filter((line) => !line.includes('REGULAR_STAFF_'));
  const environment = old_settings({ PLAN_DB_PATH: join(root, 'data/planner.db') });
  file(
    join(units, 'panels-live.service'),
    home_units(root, 'panels-live', environment)['panels-live.service']!,
  );
  const args = ['executor', 'run', '--panels-server-url', server_url];
  file(
    join(units, label),
    joined_machine_unit(['/old/node', ...args], old_settings({ PLAN_EXECUTOR_ROOT: machine })),
  );
  file(join(units, label + '.d/mine.conf'), '[Service]\nEnvironment=PLAN_EXTRA=1\n');
  for (const command of ['panels', 'staff'] as const)
    file(join(home, '.local/bin', command), home_command_wrapper(root, command));
  const runtime = join(updates, 'releases/next');
  const pending = { request_id: 'r1', runtime_path: runtime };
  file(join(updates, 'pending.json'), JSON.stringify(pending));

  const names = () =>
    [units, dirname(dirname(machine)), dirname(root), join(home, '.local/bin')]
      .concat(join(home, '.local/share'), join(units, label + '.d'))
      .map((folder) => (existsSync(folder) ? readdirSync(folder).sort() : []));
  const before = names();

  mkdirSync(join(root, 'data/update-installer-update'));
  await correct_service_files({
    system: 'linux',
    account_home: home,
    root,
    service_unit: 'panels-live.service',
    data_directory: join(root, 'data'),
    attempt_id: 'update',
    read_job: () => Promise.reject(new Error('This is for a Mac.')),
  });
  update_home_command(home, root);

  cgroup = `/user.slice/user@${process.getuid!()}.service/app.slice/${label}`;
  const running = new Set([label]);
  let ended: Promise<void> | undefined;
  service_manager.mockImplementation(async ([, , command, ...rest]) => {
    const name = basename(rest.at(-1) ?? '');
    if (command === 'show') return rest[1] === 'ControlGroup' ? cgroup : join(units, name);
    if (command === 'stop') running.delete(name);
    if (command === 'enable' && rest[0] === '--now')
      ended = supervise_machine_service(updates, 'r1');
    if (command === 'start') {
      expect(existsSync(join(units, name))).toBe(true);
      running.add(name);
      writeFileSync(join(updates, 'selection.json'), JSON.stringify(pending));
    }
    return '';
  });
  // The stop of its service ends this program on a real computer.
  void bridge_machine_service(machine, runtime, args).catch(() => {});
  await vi.waitFor(() => expect(ended).toBeDefined());
  await ended;
  for (const command of ['panels', 'staff'])
    expect(
      execFileSync(join(home, '.local/bin', command), ['--help'], {
        encoding: 'utf8',
        env: { HOME: home, PATH: '/usr/bin:/bin' },
      }),
    ).toBe('works --help\n');
  const [service] = running;
  const unit = readFileSync(join(units, service!), 'utf8');
  // The data folder has its new name too, except beside a home in a chosen folder.
  expect(unit).toContain(join(realpathSync(updates), 'releases/next/node/bin/node'));
  // Each setting has both names, so each version reads it.
  for (const text of [unit, readFileSync(join(units, service! + '.d/mine.conf'), 'utf8')])
    expect([/PLAN_/.test(text), /REGULAR_STAFF_/.test(text)]).toEqual([true, true]);
  const moved = realpathSync(machine) === join(home, '.local/share/regular-staff-machine/data');
  return { before, after: names(), service, moved };
}

test('an update keeps every name of a home in a chosen folder and of its machine code, and the Mac update helper starts through the signed app', async () => {
  if (process.platform === 'linux') {
    const own = await update_of('Deployments/Panels/current');
    expect(own.after).toEqual(own.before);
    expect(own.service).toBe('panels-executor-typescript.service');
    for (const other of [
      await update_of('.local/share/panels-home-2'),
      await update_of('Deployments/Panels/current', 'https://home.example'),
      // The release before gave the service its new name, so only the folder moves.
      await update_of('.local/share/panels-home-2', undefined, 'regular-staff-machine.service'),
    ]) {
      expect(other.service).toBe('regular-staff-machine.service');
      expect(other.moved).toBe(true);
    }
    expect(own.moved).toBe(false);
    return;
  }
  home = base;
  const app = '/Applications/Panels.app/Contents/MacOS/Panels';
  for (const [names_app, identifiers] of [
    [undefined, ['com.regularstaff.machine.app', 'com.panels.executor.typescript.app']],
    [true, ['com.regularstaff.desktop', 'com.khushaljagota.panels.desktop']],
  ] as const) {
    await start_machine_coordinator(
      { path: join(home, 'x.plist'), names_app } as never,
      'panels-machine-update-a',
      [app, '--panels-worker-spawn-v2', '/node', '/main.ts'],
    );
    const text = readFileSync(
      join(home, 'Library/LaunchAgents/panels-machine-update-a.plist'),
      'utf8',
    );
    expect(text).toContain(
      `<key>AssociatedBundleIdentifiers</key><array>${identifiers.map((one) => `<string>${one}</string>`).join('')}</array>`,
    );
    expect(text).toContain(
      `<array><string>${app}</string><string>--panels-worker-spawn-v2</string>`,
    );
  }
});
