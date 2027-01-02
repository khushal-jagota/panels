import { update_home_command } from './commands.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer as http_server } from 'node:http';
import { shell_quote } from '../conversation/worker_unit/logic.ts';
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { healthy } from '../environments/updates/installer/health.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { MAC_START_PROGRAM_FILE } from '../environments/release/configuration.ts';
import { PREVIOUS_RELEASE_REPOSITORY } from '../environments/release/source.ts';
import { install_home, check_home_port } from './home.ts';
import { UNFINISHED_FILE } from './unfinished.ts';
import { begin_home_setup } from '../home_setup/data.ts';
import { crash_restart_jobs, home_install_fixture as fixture } from './testing/home_fixture.ts';
import type {
  HomeInstallDependencies,
  HomeInstallSubmission,
  HomeServicePlan,
} from './contracts.ts';
import { HomeCleanupUnsettled } from './contracts.ts';
import { write_home_job } from '../environments/updates/darwin/jobs.ts';
import {
  create_darwin_home_io,
  DarwinHomeService,
} from '../environments/updates/darwin/service.ts';
import { create_darwin_home_service } from './darwin.ts';
import { create_linux_home_service } from './linux.ts';
import { HOME_CLEANUP_TIMEOUT_SECONDS } from './configuration.ts';
import { home_service_names, home_start_files } from './service_definition.ts';
import { initialize_candidate_home_database } from './database.ts';
import { require_application_schema } from '../core/database/admission.ts';
import { createReadAccess } from '../core/database/index.ts';

/**
 * Each time the installer forces the disk, the test sees what a power loss would leave. The real
 * flush covers the whole disk of this machine, so the hosted first install runs it instead.
 */
const disk = vi.hoisted(() => ({ forced: (): void => {} }));
vi.mock('../executor/machine/platform.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../executor/machine/platform.ts')>()),
  sync_volume: () => disk.forced(),
}));
vi.mock('../environments/updates/darwin/configuration.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../environments/updates/darwin/configuration.ts')>()),
  DARWIN_HOME_POLL_MILLISECONDS: 5,
}));

let inherited_mask: number;
beforeEach(() => {
  inherited_mask = process.umask(0o022);
});
afterEach(() => {
  process.umask(inherited_mask);
});

/** The build unpacks this archive into `launcher/` of the home package. */
function start_program_in_mac_home_package(): string {
  const archive = readFileSync(join(import.meta.dirname, '../..', MAC_START_PROGRAM_FILE));
  const programs: string[] = [];
  // Each entry in the list of a zip file starts with this mark.
  for (
    let at = archive.indexOf('PK\x01\x02');
    at >= 0;
    at = archive.indexOf('PK\x01\x02', at + 4)
  ) {
    const name = archive.toString('utf8', at + 46, at + 46 + archive.readUInt16LE(at + 28));
    if (/\/Contents\/MacOS\/[^/]+$/.test(name)) programs.push(join('launcher', name));
  }
  assert.equal(programs.length, 1);
  return programs[0]!;
}

test('Mac job conversion refuses pre-existing and late hard links before either file write', async () => {
  const f = await fixture(),
    path = join(f.account, 'installer.plist');
  const job = {
    Label: 'com.panels.test',
    ProgramArguments: ['/unused/node'],
    WorkingDirectory: f.account,
    EnvironmentVariables: {},
  };
  let converted = false;
  const io = create_darwin_home_io(f.deps.execution, f.deps.environment, {
    command: async () => {
      converted = true;
      linkSync(path, join(f.account, 'late-link'));
      return { code: 0, stdout: '<plist/>', stderr: '' };
    },
  });
  try {
    linkSync(f.foreign, path);
    await assert.rejects(write_home_job(path, job, io, readFileSync(f.foreign)), /no longer owns/);
    assert.equal(converted, false);
    assert.equal(readFileSync(f.foreign, 'utf8'), 'existing account data');
    rmSync(path);
    await assert.rejects(write_home_job(path, job, io), /replacement changed/);
    assert.equal(converted, true);
    assert.equal(readFileSync(join(f.account, 'late-link'), 'utf8'), JSON.stringify(job) + '\n');
    const installed_plist = join(f.request.root, 'agents/home.plist'),
      alias = join(f.account, 'installation-alias');
    await assert.rejects(
      install_home(f.request, {
        ...f.deps,
        service: async () => ({
          ...f.service,
          links: [],
          files: [
            {
              path: installed_plist,
              content: JSON.stringify(job) + '\n',
              mode: 0o600,
              format: 'plist-json',
            },
          ],
        }),
        command: async () => {
          linkSync(installed_plist, alias);
          return { code: 0, stdout: '<converted-plist/>', stderr: '' };
        },
      }),
      /Retained/,
    );
    assert.equal(readFileSync(alias, 'utf8'), JSON.stringify(job) + '\n');
    assert(existsSync(f.request.root));
  } finally {
    await f.close();
  }
});

test('Mac rollback boots out the authenticated failed candidate while launchd has no supervisor PID', async () => {
  for (const names_app of [false, true]) await rollback(names_app);
  async function rollback(names_app: boolean) {
    const f = await fixture();
    try {
      const { root, service: label } = f.request;
      mkdirSync(join(root, 'app/node/bin'), { recursive: true });
      writeFileSync(join(root, 'app/node/bin/node'), '', { mode: 0o700 });
      const plan = await create_darwin_home_service(f.request, f.deps, false, names_app);
      for (const file of plan.files) {
        mkdirSync(dirname(file.path), { recursive: true });
        writeFileSync(file.path, file.content, { mode: file.mode });
      }
      const target = `gui/${f.deps.uid}/${label}`;
      const plist = join(root, 'agents', label + '.plist');
      const command: string[] = JSON.parse(plan.files[0]!.content).ProgramArguments;
      const launcher = join(root, 'app', start_program_in_mac_home_package());
      assert.deepEqual(command, [
        ...(names_app ? [launcher, '--panels-worker-spawn-v2'] : []),
        join(root, 'app/bin/panels'),
        'serve',
      ]);
      let loaded = true,
        foreign = false,
        bootouts = 0;
      const ok = { code: 0, stdout: '', stderr: '' };
      const io = create_darwin_home_io(f.deps.execution, f.deps.environment, {
        processes: () => new Map(),
        process: () => {
          throw new Error('This launchd job has no process');
        },
        async command(argv) {
          if (argv[0] === '/usr/bin/plutil')
            return { ...ok, stdout: readFileSync(argv.at(-1)!, 'utf8') };
          if (argv[1] === 'print') {
            if (!loaded || argv[2] !== target)
              return { code: 113, stdout: '', stderr: 'Could not find service' };
            const fields = [
              // The switch in Login Items started the job again.
              `path = ${names_app ? '(submitted by smd.87)' : plist}`,
              `program = ${foreign ? '/foreign' : command[0]}`,
              `working directory = ${root}`,
              'arguments = {',
              ...command,
              '}',
              'environment = {',
              `PLAN_DB_PATH => ${root}/data/planner.db`,
              `PLAN_CONFIG_PATH => ${root}/data/config.yaml`,
              '}',
            ];
            return { ...ok, stdout: fields.join('\n') };
          }
          if (argv[1] === 'bootstrap') {
            assert.equal(argv[3], plist);
            assert(!loaded, 'launchd refuses a job that it has already');
            loaded = true;
            return ok;
          }
          assert.deepEqual(argv, ['/bin/launchctl', 'bootout', target]);
          bootouts++;
          loaded = false;
          return ok;
        },
      });
      const home = new DarwinHomeService(root, target, io);
      // A job with parts of both forms is not a job of this home.
      const whole = readFileSync(plist, 'utf8');
      const { AssociatedBundleIdentifiers: _app, ...unnamed } = JSON.parse(whole);
      writeFileSync(
        plist,
        JSON.stringify(
          names_app
            ? unnamed
            : { ...unnamed, AssociatedBundleIdentifiers: ['com.khushaljagota.panels.desktop'] },
        ),
      );
      await assert.rejects(home.stop(), /does not bind the expected installation/);
      writeFileSync(plist, whole);
      await assert.rejects(home.validate_running_home(), /no running supervisor/);
      await assert.rejects(home.stop(), /no running supervisor/);
      loaded = false;
      await home.start();
      foreign = true;
      await assert.rejects(home.stop(), /different program/);
      assert.equal(bootouts, 0);
      foreign = false;
      await home.stop();
      assert.equal(bootouts, 1);
      assert.equal(loaded, false);
    } finally {
      await f.close();
    }
  }
});

// Distinct gap: a scheduled job's own process churn during stop failed release PR #1326's update.
test('Mac stop captures again when the stall watchdog starts during it, and refuses a changed home only before the update stopped it', async () => {
  const f = await fixture();
  try {
    const { root, service: label } = f.request;
    mkdirSync(join(root, 'app/node/bin'), { recursive: true });
    writeFileSync(join(root, 'app/node/bin/node'), '', { mode: 0o700 });
    const plan = await create_darwin_home_service(
      f.request,
      { ...f.deps, system: 'darwin' },
      false,
      true,
    );
    for (const file of plan.files) {
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content, { mode: file.mode });
    }
    const start_files = home_start_files({
      system: 'darwin',
      account_home: f.account,
      root,
      service: label,
    }).filter((file) => !file.update_job && !file.path.endsWith('.machine.plist'));
    assert.deepEqual(
      start_files.map((file) => file.path).sort(),
      [...plan.links, ...plan.files.filter((file) => file.format === 'plist-json')]
        .map((file) => file.path)
        .sort(),
    );
    for (const { path, inside_home } of start_files)
      assert.equal(inside_home, path.startsWith(root + '/'));
    const domain = `gui/${f.deps.uid}`,
      watchdog = label + '.stall-watchdog',
      maintenance = label + '.maintenance';
    const uid = process.getuid!(),
      home_process = { pid: 100, parent: 1, birth: 'home', uid },
      watchdog_process = { pid: 200, parent: 1, birth: 'watchdog', uid };
    const loaded = new Set([label]),
      running = new Map([[100, home_process]]),
      pids = new Map([[label, 100]]),
      bootouts: string[] = [],
      // A booted-out job that launchd still lists until its next read.
      tearing_down = new Set<string>();
    let snapshots = 0,
      watchdog_reads = 0,
      start_watchdog_on_read = 0,
      home_reads = 0,
      restart_home_on_reads: number[] = [];
    const ok = { code: 0, stdout: '', stderr: '' };
    const overrides = {
      processes: () => (snapshots++ === 0 ? new Map([[100, home_process]]) : new Map(running)),
      process: (pid: number) => running.get(pid) ?? null,
      async command(argv: readonly string[]) {
        if (argv[0] === '/usr/bin/plutil')
          return { ...ok, stdout: readFileSync(argv.at(-1)!, 'utf8') };
        const job_label = argv[2]!.slice(domain.length + 1);
        if (argv[1] === 'print') {
          if (job_label === watchdog && ++watchdog_reads === start_watchdog_on_read) {
            running.set(201, { ...watchdog_process, pid: 201, birth: 'second watchdog' });
            pids.set(watchdog, 201);
          }
          if (job_label === label && restart_home_on_reads.includes(++home_reads)) {
            const pid = 1000 + home_reads;
            running.delete(pids.get(label)!);
            running.set(pid, { ...home_process, pid, birth: `home ${pid}` });
            pids.set(label, pid);
          }
          if (tearing_down.delete(job_label)) loaded.delete(job_label);
          else if (!loaded.has(job_label))
            return { code: 113, stdout: '', stderr: 'Could not find service' };
          const plist = join(root, 'agents', job_label + '.plist'),
            job = JSON.parse(readFileSync(plist, 'utf8')),
            pid = pids.get(job_label);
          return {
            ...ok,
            stdout: [
              `path = ${plist}`,
              `program = ${job.ProgramArguments[0]}`,
              `working directory = ${job.WorkingDirectory}`,
              'arguments = {',
              ...job.ProgramArguments,
              '}',
              'environment = {',
              ...Object.entries(job.EnvironmentVariables).map(
                ([key, value]) => `${key} => ${value}`,
              ),
              '}',
              ...(pid === undefined ? [] : [`pid = ${pid}`]),
            ].join('\n'),
          };
        }
        assert.equal(argv[1], 'bootout');
        bootouts.push(job_label);
        if (job_label === maintenance) tearing_down.add(job_label);
        else loaded.delete(job_label);
        running.delete(pids.get(job_label)!);
        pids.delete(job_label);
        return ok;
      },
    };
    // The home process stays strict: a home PID outside the inventory refuses before any bootout.
    const strict = create_darwin_home_io(f.deps.execution, f.deps.environment, {
      ...overrides,
      processes: () => new Map(),
    });
    await assert.rejects(
      new DarwinHomeService(root, `${domain}/${label}`, strict).stop(),
      /Loaded Mac job process identity is unavailable/,
    );
    assert.deepEqual(bootouts, []);
    loaded.add(watchdog);
    running.set(200, watchdog_process);
    pids.set(watchdog, 200);
    const io = create_darwin_home_io(f.deps.execution, f.deps.environment, overrides);
    // The signed program of a new home is between launchd and the supervisor, so launchd's process
    // is the parent of the supervisor.
    const running_home = new DarwinHomeService(root, `${domain}/${label}`, io);
    running.set(101, { ...home_process, pid: 101, parent: 100, birth: 'supervisor' });
    await running_home.validate_running_home(101);
    await assert.rejects(running_home.validate_running_home(100), /differs from this process/);
    running.delete(101);
    await new DarwinHomeService(root, `${domain}/${label}`, io).stop();
    assert.equal(snapshots, 2);
    assert.deepEqual(bootouts, [watchdog, label]);
    assert.equal(loaded.size, 0);
    // A watchdog starts between its first read and its read before bootout, after maintenance
    // was already booted out. The next pass does not boot maintenance out a second time.
    bootouts.length = 0;
    snapshots = 1;
    for (const job of [label, maintenance, watchdog]) loaded.add(job);
    running.set(100, home_process);
    pids.set(label, 100);
    start_watchdog_on_read = watchdog_reads + 2;
    await new DarwinHomeService(root, `${domain}/${label}`, io).stop();
    assert.deepEqual(bootouts, [maintenance, watchdog, label]);
    assert.equal(snapshots, 3);
    assert.equal(loaded.size, 0);
    // The home job is read once for the capture and once more before its bootout.
    const load_home = (restarts: number[]) => {
      bootouts.length = 0;
      home_reads = 0;
      restart_home_on_reads = restarts;
      loaded.add(label);
      running.clear();
      running.set(100, home_process);
      pids.set(label, 100);
    };
    for (const [restarts, refusal] of [
      [[1], /process identity is unavailable/],
      [[2], /changed before stop/],
    ] as const) {
      load_home([...restarts]);
      await assert.rejects(new DarwinHomeService(root, `${domain}/${label}`, io).stop(), refusal);
      assert.deepEqual(bootouts, []);
    }
    // A failed new version restarts at both reads, and more often than a helper job is allowed to.
    load_home([1, 2, 3, 4, 5, 7]);
    const failed_update = new DarwinHomeService(root, `${domain}/${label}`, io);
    failed_update.phase = 'started';
    await failed_update.stop();
    assert.equal(home_reads, 10);
    assert.deepEqual(bootouts, [label]);
    assert.equal(failed_update.phase, 'stopped');
    // A process of another user is never stopped, also when the stop can look again.
    load_home([]);
    running.set(100, { ...home_process, uid: uid + 1 });
    const foreign = new DarwinHomeService(
      root,
      `${domain}/${label}`,
      create_darwin_home_io(
        { ...f.deps.execution, deadline: performance.now() / 1000 + 0.3 },
        f.deps.environment,
        overrides,
      ),
    );
    foreign.phase = 'started';
    await assert.rejects(foreign.stop());
    assert(home_reads > 1);
    assert.deepEqual(bootouts, []);
  } finally {
    await f.close();
  }
});

test('fresh database initialization closes its child before activation and failed install cleanup retains foreign data', async () => {
  const f = await fixture();
  const candidate = fileURLToPath(new URL('../../', import.meta.url)),
    path = join(f.base, 'fresh.sqlite'),
    link = join(f.base, 'dangling.sqlite'),
    absent = join(f.base, 'must-not-be-created.sqlite');
  const spawn = f.owner.spawn.bind(f.owner);
  let spawns = 0,
    closes = 0;
  f.owner.spawn = ((...args: Parameters<ChildProcesses['spawn']>) => {
    const child = spawn(...args);
    spawns++;
    child.once('close', () => {
      closes++;
    });
    return child;
  }) as ChildProcesses['spawn'];
  const began = performance.now();
  try {
    const machine = join(f.base, 'machine-data');
    mkdirSync(machine);
    await initialize_candidate_home_database(
      candidate,
      path,
      f.deps.execution,
      process.execPath,
      machine,
      'Asia/Tokyo',
    );
    const identity = JSON.parse(readFileSync(join(machine, 'identity.json'), 'utf8'));
    const credential_file = join(machine, 'machine-credential.json');
    const credential = JSON.parse(readFileSync(credential_file, 'utf8')).credential;
    assert.equal(statSync(credential_file).mode & 0o777, 0o600);
    assert.match(credential, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(spawns, 1);
    assert.equal(closes, 1);
    require_application_schema(path);
    const reader = createReadAccess(path);
    try {
      reader.read((sql) => {
        assert.equal(
          sql.get<{ owner_time_zone: string }>(
            'SELECT owner_time_zone FROM attention_history_metadata',
          )?.owner_time_zone,
          'Asia/Tokyo',
        );
        assert.deepEqual(sql.all('SELECT name FROM projects'), []);
        assert(
          (sql.get<{ count: number }>('SELECT count(*) AS count FROM managed_skills')?.count ?? 0) >
            0,
        );
        // Its Worker types come with the packages that the person adds.
        assert.deepEqual(sql.all('SELECT worker_type FROM worker_types'), []);
        assert(sql.get("SELECT 1 FROM managers WHERE id='chief'"));
        const registered = sql.get<{ credential_sha256: string; is_home: number }>(
          'SELECT credential_sha256,is_home FROM machine_executor_credentials JOIN machines USING(machine_id) WHERE machine_id=?',
          [identity.machine_id],
        );
        assert.equal(
          registered?.credential_sha256,
          createHash('sha256').update(credential).digest('hex'),
        );
        assert.equal(identity.machine_id, HOME_MACHINE_ID);
        assert.equal(registered?.is_home, 1);
      });
    } finally {
      reader.close();
    }
    const bytes = readFileSync(path);
    await assert.rejects(
      initialize_candidate_home_database(candidate, path, f.deps.execution, process.execPath),
      /already exists/,
    );
    assert.deepEqual(readFileSync(path), bytes);
    symlinkSync(absent, link);
    await assert.rejects(
      initialize_candidate_home_database(candidate, link, f.deps.execution, process.execPath),
      /already exists/,
    );
    assert.equal(readlinkSync(link), absent);
    assert(!existsSync(absent));
    assert.equal(spawns, 3);
    assert.equal(closes, 3);
    console.log(
      JSON.stringify({
        proof: 'candidate fresh database seed/bootstrap and exclusive refusal',
        spawns,
        closes,
        seconds: (performance.now() - began) / 1000,
      }),
    );
    await assert.rejects(
      install_home(f.request, {
        ...f.deps,
        healthy: async () => {
          f.controller.abort(new Error('operator interrupt'));
          f.owner.seal();
          return false;
        },
      }),
      /did not report ready/,
    );
    assert.deepEqual(f.events, ['initialize', 'start', 'stop']);
    assert(!existsSync(f.request.root));
    assert(!existsSync(join(f.base, 'new-parent')));
    assert(!existsSync(f.unit));
    assert(!existsSync(join(f.account, '.local')));
    assert.equal(readFileSync(f.foreign, 'utf8'), 'existing account data');
  } finally {
    await f.close();
  }
});

test('replacement root and changed service files retain their trees before any unlink', async () => {
  const f = await fixture();
  try {
    const deps = {
      ...f.deps,
      healthy: async () => {
        renameSync(f.request.root, f.request.root + '-original');
        mkdirSync(f.request.root);
        writeFileSync(join(f.request.root, 'foreign'), 'replacement root');
        return false;
      },
    };
    await assert.rejects(install_home(f.request, deps), /Retained/);
    assert.equal(readFileSync(join(f.request.root, 'foreign'), 'utf8'), 'replacement root');
    assert(existsSync(join(f.request.root + '-original', 'app/sealed')));
    assert(existsSync(f.unit));
  } finally {
    await f.close();
  }
  const changed = await fixture();
  try {
    await assert.rejects(
      install_home(changed.request, {
        ...changed.deps,
        healthy: async () => {
          writeFileSync(changed.unit, 'foreign unit');
          return false;
        },
      }),
      /Retained/,
    );
    assert(existsSync(join(changed.request.root, 'app/sealed')));
    assert.equal(readFileSync(changed.unit, 'utf8'), 'foreign unit');
  } finally {
    await changed.close();
  }
  const darwin = await fixture(),
    controls: string[][] = [];
  let loaded: string | undefined,
    plan: HomeServicePlan | undefined,
    foreign = true,
    stopping = false,
    persistent = false,
    expired = false,
    polls = 0;
  try {
    await assert.rejects(
      install_home(darwin.request, {
        ...darwin.deps,
        system: 'darwin',
        architecture: 'arm64',
        service: async (request, host, { names_app }) =>
          (plan = await create_darwin_home_service(
            request,
            host,
            true,
            names_app,
            crash_restart_jobs,
          )),
        async command(argv) {
          if (argv[0] === '/usr/bin/plutil')
            return { code: 0, stdout: readFileSync(argv.at(-1)!, 'utf8'), stderr: '' };
          if (argv[1] === 'print') {
            if (loaded && stopping) {
              polls++;
              if (persistent) expired = true;
              else if (polls > 1) loaded = undefined;
            }
            if (!loaded) return { code: 1, stdout: '', stderr: 'Could not find service' };
            const job = JSON.parse(readFileSync(loaded, 'utf8'));
            return {
              code: 0,
              stdout: foreign
                ? `path = ${loaded}\nprogram = /foreign/idle-program\n`
                : `path = ${loaded}\nprogram = ${job.ProgramArguments[0]}\nworking directory = ${job.WorkingDirectory}\narguments = {\n${job.ProgramArguments.join('\n')}\n}\nenvironment = {\n${Object.entries(
                    job.EnvironmentVariables,
                  )
                    .map(([key, value]) => `${key} => ${value}`)
                    .join('\n')}\n}\n`,
              stderr: '',
            };
          }
          controls.push([...argv]);
          if (argv[1] === 'bootstrap') {
            assert.notEqual(loaded, argv.at(-1), 'launchd refuses a job that it has already');
            loaded = argv.at(-1)!;
          }
          if (argv[1] === 'bootout') stopping = true;
          return { code: 0, stdout: '', stderr: '' };
        },
      }),
      /Retained/,
    );
    assert(loaded);
    assert(!controls.some((argv) => argv[1] === 'bootout'));
    assert(existsSync(join(darwin.request.root, 'app/sealed')));
    assert(existsSync(loaded));
    const path = loaded,
      bytes = readFileSync(path);
    assert.deepEqual(JSON.parse(bytes.toString()).KeepAlive, { SuccessfulExit: false });
    // Login Items shows one row only if every job names the app and starts through the program.
    for (const { path, format, content } of plan!.files)
      if (format) {
        const job = JSON.parse(content);
        assert.deepEqual(job.AssociatedBundleIdentifiers, [
          'com.regularstaff.desktop',
          'com.khushaljagota.panels.desktop',
        ]);
        const folder = path.endsWith('.machine.plist') ? 'machine/runtime' : 'app';
        const program = join(folder, start_program_in_mac_home_package());
        assert.equal(job.ProgramArguments[0], join(darwin.request.root, program));
      }
    const assert_owned = async (current: string) => {
      assert.equal(current, path);
      assert.deepEqual(readFileSync(current), bytes);
    };
    foreign = false;
    controls.length = 0;
    await plan!.stop(darwin.deps.execution, assert_owned);
    assert.equal(polls, 2);
    assert.equal(controls.filter((argv) => argv[1] === 'bootout').length, 1);
    assert(existsSync(path));
    loaded = path;
    stopping = false;
    persistent = true;
    controls.length = 0;
    const actual_now = performance.now.bind(performance);
    const clock = vi
      .spyOn(performance, 'now')
      .mockImplementation(() => actual_now() + (expired ? 1000 : 0));
    try {
      await assert.rejects(
        plan!.stop({ ...darwin.deps.execution, deadline: actual_now() / 1000 + 0.5 }, assert_owned),
        /time budget/,
      );
      assert.equal(controls.filter((argv) => argv[1] === 'bootout').length, 1);
      assert(existsSync(path));
    } finally {
      clock.mockRestore();
    }
  } finally {
    await darwin.close();
  }
});

test('a Linux home installs every scheduled job, writes the panels command, and keeps the update token out of its units', async () => {
  const f = await fixture(),
    commands: string[] = [];
  try {
    const root = join(realpathSync(f.base), 'new-parent', 'home'),
      unit_directory = join(f.account, '.config/systemd/user'),
      command_link = join(f.account, '.local/bin/panels');
    let lingers = false,
      may_linger = false;
    const steps: string[] = [];
    const deps: HomeInstallDependencies = {
      ...f.deps,
      service: (request, host) => create_linux_home_service(request, host),
      healthy: async () => true,
      report_step: (text) => steps.push(text),
      async command(argv) {
        commands.push(argv.join(' '));
        if (argv.includes('enable-linger')) lingers = may_linger;
        const stdout = argv.includes('--property=Linger')
          ? lingers
            ? 'yes\n'
            : 'no\n'
          : argv.includes('--property=LoadState')
            ? 'not-found\n'
            : '';
        return { code: 0, stdout, stderr: '' };
      },
    };
    const usual = {
      ...f.request,
      root: join(f.account, '.local/share/panels-home'),
      service: 'com.panels.home',
    };
    const other = join(f.account, '.local/share/regular-staff-home');
    mkdirSync(other, { recursive: true });
    await assert.rejects(install_home(usual, deps), /regular-staff-home/);
    assert.deepEqual(readdirSync(other), []);
    rmSync(other, { recursive: true });
    mkdirSync(unit_directory, { recursive: true });
    const other_unit = join(unit_directory, 'com.regularstaff.home.service');
    writeFileSync(other_unit, 'kept');
    await assert.rejects(install_home(usual, deps), /com.regularstaff.home.service/);
    assert.equal(readFileSync(other_unit, 'utf8'), 'kept');
    rmSync(other_unit);
    const own_unit = join(unit_directory, 'com.panels.home.service');
    writeFileSync(own_unit, 'kept');
    await assert.rejects(
      install_home({ ...usual, service: 'com.example.custom' }, deps),
      /then install again: sudo loginctl enable-linger /,
    );
    assert.equal(readFileSync(own_unit, 'utf8'), 'kept');
    rmSync(own_unit);
    const before = readdirSync(f.base, { recursive: true }).sort();
    await assert.rejects(
      install_home(
        { ...f.request, root: join(f.account, '.local/share/regular-staff/home') },
        deps,
      ),
      /outside the Linux app folder/,
    );
    await assert.rejects(
      install_home(f.request, deps),
      /then install again: sudo loginctl enable-linger /,
    );
    assert.deepEqual(readdirSync(f.base, { recursive: true }).sort(), before);
    assert.deepEqual(steps, []);
    may_linger = true;
    assert.equal(await install_home(f.request, deps), `http://127.0.0.1:${f.request.port}`);
    // The app shows only the steps that it knows by name.
    const { HOME_INSTALL_STEPS } = (await import(
      new URL('../../desktop/src/this_computer/install_steps.ts', import.meta.url).href
    )) as { HOME_INSTALL_STEPS: readonly string[] };
    assert.deepEqual(steps, [
      'Regular Staff keeps running after you log out.',
      ...HOME_INSTALL_STEPS,
    ]);
    const units = Object.fromEntries(
      readdirSync(unit_directory).map((name) => [
        name,
        readFileSync(join(unit_directory, name), 'utf8'),
      ]),
    );
    assert.deepEqual(Object.keys(units).sort(), [
      'com.panels.test.backup.service',
      'com.panels.test.backup.timer',
      'com.panels.test.machine.service',
      'com.panels.test.maintenance.service',
      'com.panels.test.maintenance.timer',
      'com.panels.test.service',
      'com.panels.test.stall-watchdog.service',
      'com.panels.test.stall-watchdog.timer',
    ]);
    // The list that a clean start reads names every file here, and only an update adds more.
    const start_files = home_start_files({
      system: 'linux',
      account_home: f.account,
      root,
      service: f.request.service,
    }).filter((file) => !file.update_job);
    assert.deepEqual(
      start_files.map((file) => file.path).sort(),
      Object.keys(units)
        .map((name) => join(unit_directory, name))
        .sort(),
    );
    assert(start_files.every((file) => !file.inside_home));
    // The first installer check runs before the download, with its own copy of the names.
    const bootstrap = readFileSync(
      new URL('../../scripts/regular_staff_install.py', import.meta.url),
      'utf8',
    );
    const suffixes = (name: string) =>
      [...new RegExp(`^${name} = \\(([^)]*)\\)`, 'm').exec(bootstrap)![1]!.matchAll(/"([^"]*)"/g)]
        .map((match) => f.request.service + match[1])
        .sort();
    assert.deepEqual(suffixes('HOME_UNITS'), Object.keys(units).sort());
    assert.deepEqual(suffixes('HOME_LAUNCH_AGENTS'), home_service_names(f.request.service).sort());
    const machine_unit = units['com.panels.test.machine.service']!;
    assert.match(units['com.panels.test.service']!, /^OOMScoreAdjust=-500$/m);
    assert.match(units['com.panels.test.service']!, /^KillMode=mixed$/m);
    assert(!Object.values(units).some((unit) => unit.includes('PrivateTmp')));
    // systemd reads one dollar sign as the start of a variable, and two as a plain dollar sign.
    assert(machine_unit.includes('exec \\"$$@\\""'));
    for (const unit of [units['com.panels.test.service']!, machine_unit])
      assert.match(unit, /^Restart=always\nRestartSec=5\nTimeoutStopSec=90$/m);
    for (const timer of ['backup', 'maintenance', 'stall-watchdog'])
      assert(commands.includes(`systemctl --user enable --now com.panels.test.${timer}.timer`));
    assert.match(units['com.panels.test.service']!, /^Delegate=yes$/m);
    const panels = JSON.stringify(join(root, 'app/bin/panels'));
    assert(
      units['com.panels.test.maintenance.service']!.includes(
        `\nExecStart=${panels} "environment" "cleanup" "--apply"\n`,
      ),
    );
    assert(
      units['com.panels.test.stall-watchdog.service']!.includes(
        `\nExecStart=${panels} "stalls" "watchdog" "--db" `,
      ),
    );
    const token_file = join(root, 'data/secrets/update-token');
    for (const [name, content] of Object.entries(units)) {
      if (name === 'com.panels.test.machine.service') {
        assert(!content.includes('REGULAR_STAFF_UPDATE_TOKEN_FILE'));
        assert(content.includes(`REGULAR_STAFF_EXECUTOR_ROOT=${join(root, 'machine/data')}`));
        assert(content.includes(join(root, 'machine/providers')));
        assert(!content.includes(join(root, 'app/agent_backends')));
      } else if (name.endsWith('.service')) {
        assert(!content.includes('CODEX_HOME'));
        assert(!content.includes('CLAUDE_CONFIG_DIR'));
        assert(
          content.includes(
            `Environment="REGULAR_STAFF_UPDATE_REPOSITORY=${PREVIOUS_RELEASE_REPOSITORY}"`,
          ),
        );
        assert(content.includes(`Environment="REGULAR_STAFF_UPDATE_TOKEN_FILE=${token_file}"`));
      }
    }
    assert(!existsSync(token_file));
    assert.equal(statSync(dirname(token_file)).mode & 0o777, 0o700);
    const wrapper = `#!/bin/sh\nexec ${shell_quote(join(root, 'app/bin/panels'))} "$@"\n`;
    assert.equal(readFileSync(command_link, 'utf8'), wrapper);
    assert.equal(statSync(command_link).mode & 0o777, 0o755 & ~process.umask());
    const staff = join(f.account, '.local/bin/staff');
    const app = join(root, 'app/bin/panels');
    mkdirSync(dirname(app), { recursive: true });
    writeFileSync(app, '#!/bin/sh\nprintf "%s\\n" "$PLAN_COMMAND_NAME" "$@"\n', { mode: 0o755 });
    assert.equal(
      spawnSync(staff, ['two words', '*'], { encoding: 'utf8' }).stdout,
      'staff\ntwo words\n*\n',
    );
    const second = { ...f.request, root: join(f.base, 'second'), service: 'com.panels.other' };
    await assert.rejects(
      install_home(second, { ...deps, service: async () => f.service }),
      /panels command already exists/,
    );
    assert(!existsSync(second.root));
    assert.equal(readFileSync(command_link, 'utf8'), wrapper);
    update_home_command(f.account, second.root);
    const original = readFileSync(staff, 'utf8');
    assert(original.includes(app));
    writeFileSync(staff, original + '# personal');
    chmodSync(staff, 0o444);
    const note = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      update_home_command(f.account, root);
      assert.equal(readFileSync(staff, 'utf8'), original + '# personal');
      assert.equal(note.mock.calls.length, 1);
      assert.match(note.mock.calls[0]![0], /cannot add staff.*use panels/);
      rmSync(staff);
      symlinkSync(join(f.account, 'missing'), staff);
      update_home_command(f.account, root);
      assert.equal(readlinkSync(staff), join(f.account, 'missing'));
    } finally {
      note.mockRestore();
    }
    // The first machine writes a crontab line when it starts, so an install that stops after that
    // takes the line away, and only after the machine stopped.
    commands.length = 0;
    const removed: string[] = [];
    await assert.rejects(
      install_home(
        { ...second, skip_command_link: true },
        {
          ...deps,
          admit: async () => {},
          initialize_database: async (_app, path) => writeFileSync(path, 'new database'),
          machine_healthy: async () => {
            throw new Error('stopped while the machine connects');
          },
          async command(argv, ...rest) {
            if (argv.includes('is-active')) return { code: 3, stdout: 'inactive\n', stderr: '' };
            if (argv.includes('--property=FragmentPath'))
              return { code: 0, stdout: join(unit_directory, argv[3]!) + '\n', stderr: '' };
            return deps.command(argv, ...rest);
          },
          remove_comeback(unit) {
            assert(commands.includes('systemctl --user stop com.panels.other.machine.service'));
            removed.push(unit);
            return true;
          },
        },
      ),
      /stopped while the machine connects/,
    );
    assert.deepEqual(removed, [join(unit_directory, 'com.panels.other.machine.service')]);
    assert(!existsSync(second.root));
  } finally {
    await f.close();
  }
});

test('a refused first machine rolls back the whole new home, and a test home never touches the account command', async () => {
  // Normal install coverage refuses a shared command. It does not prove the explicit
  // opt-out leaves that command outside successful installation and failed cleanup.
  for (const [own_command, machine_failure] of [
    [false, false],
    [false, true],
    [true, true],
  ] as const) {
    const f = await fixture();
    try {
      const command = join(f.account, '.local/bin/panels');
      if (!own_command) {
        mkdirSync(dirname(command), { recursive: true });
        writeFileSync(command, 'existing live command\n', { mode: 0o755 });
      }
      const before = own_command ? null : statSync(command);
      const install = install_home(
        { ...f.request, skip_command_link: !own_command },
        {
          ...f.deps,
          healthy: async () => true,
          machine_healthy: async () => {
            assert(existsSync(command));
            if (machine_failure) throw new Error('first machine refused');
          },
        },
      );
      if (machine_failure) {
        await assert.rejects(install, /first machine refused/);
        assert.deepEqual(f.events, ['initialize', 'start', 'machine', 'stop']);
        assert(!existsSync(f.request.root));
        assert(!existsSync(f.unit));
      } else {
        assert.equal(await install, `http://127.0.0.1:${f.request.port}`);
        assert(existsSync(f.request.root));
      }
      assert.equal(readFileSync(f.foreign, 'utf8'), 'existing account data');
      if (!before) {
        assert(!existsSync(command));
        continue;
      }
      assert.equal(readFileSync(command, 'utf8'), 'existing live command\n');
      const after = statSync(command);
      assert.equal(after.ino, before.ino);
      assert.equal(after.mode, before.mode);
      assert.equal(after.mtimeMs, before.mtimeMs);
    } finally {
      await f.close();
    }
  }
});

// Risk: a stopped install leaves a whole release in a hidden folder, or the next install deletes
// the folder that another installer still unpacks into.
test('an install removes the hidden folders of stopped installers, and no other', async () => {
  const f = await fixture();
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const hidden = '.panels-home-admission-';
  const folder = (name: string, before_start = false) => {
    const path = join(f.base, hidden + name);
    mkdirSync(join(path, 'app'), { recursive: true });
    writeFileSync(join(path, 'app/file'), 'release');
    if (before_start) utimesSync(path, 1, 1);
  };
  folder(`${gone}-AbC123`);
  folder(`${process.pid}-AbC123`);
  // The clock can jump, so the age says nothing about a folder that names a process.
  folder(`${process.pid}-old123`, true);
  folder('AbC123');
  folder('old123', true);
  folder(`${gone}-`);
  writeFileSync(join(f.base, hidden + 'file'), 'kept');
  let left: string[] = [];
  try {
    await assert.rejects(
      install_home(f.request, {
        ...f.deps,
        extract: async (_archive, destination) => {
          const own = basename(dirname(destination));
          assert(own.startsWith(`${hidden}${process.pid}-`));
          left = readdirSync(f.base).filter((name) => name.startsWith(hidden) && name !== own);
          throw new Error('stop here');
        },
      }),
      /stop here/,
    );
    const kept = [`${process.pid}-AbC123`, `${process.pid}-old123`, 'AbC123', `${gone}-`, 'file'];
    assert.deepEqual(left.sort(), kept.map((name) => hidden + name).sort());
  } finally {
    await f.close();
  }
});

test('setup after a power loss removes only an untouched unfinished folder that carries its mark', async () => {
  const f = await fixture();
  const request: HomeInstallSubmission = { ...f.request, root: join(f.base, 'home') };
  const command = join(f.account, '.local/bin/panels'),
    start_file = join(f.account, 'home.plist');
  const deps: HomeInstallDependencies = {
    ...f.deps,
    service: async () => ({ ...f.service, async start_home() {} }),
    initialize_database: async (_app, path) => {
      writeFileSync(path, 'new database');
      begin_home_setup(path);
    },
    healthy: async () => true,
    prepare_machine: async (_app, runtime) => mkdirSync(runtime),
  };
  const again = { ...request, remove_unfinished: true };
  const mac: HomeInstallDependencies = { ...deps, system: 'darwin', architecture: 'arm64' };
  const start_files = (system: 'linux' | 'darwin') =>
    home_start_files({
      system,
      account_home: f.account,
      root: request.root,
      service: request.service,
    });
  const write = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'start file');
  };
  const listed = (root: string) => readdirSync(root, { recursive: true }).map(String).sort();
  try {
    // The power goes during the longest step, so no rollback runs: keep a copy of what is on disk.
    const lost = join(f.base, 'lost');
    await assert.rejects(
      install_home(request, {
        ...deps,
        prepare_machine: async () => {
          assert(
            ![command, start_file, f.unit].some((path) => existsSync(path)),
            'nothing outside the folder yet',
          );
          cpSync(request.root, lost, { recursive: true, verbatimSymlinks: true });
          throw new Error('power lost');
        },
      }),
      /power lost/,
    );
    assert(!existsSync(request.root));
    const restore = () => {
      rmSync(request.root, { recursive: true, force: true });
      cpSync(lost, request.root, { recursive: true, verbatimSymlinks: true });
      const mark = join(request.root, UNFINISHED_FILE);
      // The installer that wrote the mark is gone.
      const record = JSON.parse(readFileSync(mark, 'utf8'));
      assert.equal(record.installer_pid, process.pid);
      writeFileSync(mark, JSON.stringify({ ...record, installer_pid: 2 ** 30 }));
    };
    const refused = async (
      change: (root: string) => void,
      message: RegExp,
      submitted: HomeInstallSubmission = again,
      host = deps,
    ) => {
      restore();
      change(request.root);
      const before = listed(request.root);
      await assert.rejects(install_home(submitted, host), message);
      assert.deepEqual(listed(request.root), before);
    };
    const file = (path: string) => (root: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), 'work');
    };
    await refused(() => {}, /already exists/, request);
    // A home installed before the mark existed, and a mark that names another folder.
    await refused((root) => rmSync(join(root, UNFINISHED_FILE)), /already exists/);
    await refused((root) => {
      const mark = join(root, UNFINISHED_FILE);
      const record = JSON.parse(readFileSync(mark, 'utf8'));
      writeFileSync(mark, JSON.stringify({ ...record, root: '/elsewhere' }));
    }, /already exists/);
    await refused((root) => {
      const mark = join(root, UNFINISHED_FILE);
      const record = JSON.parse(readFileSync(mark, 'utf8'));
      writeFileSync(mark, JSON.stringify({ ...record, installer_pid: process.pid }));
    }, /last setup is still running/);
    for (const path of [
      'data/planner.db', // a changed database: a message to The Boss, a joined machine
      'data/planner.db-wal',
      'data/secrets/sign-in',
      'data/files/upload.png',
      'workspaces/project/file',
      'machine/data/conversation',
      'agents/another.plist',
      'notes.txt',
    ])
      await refused(file(path), /unfinished setup holds work, so the app did not remove it/);
    await refused((root) => {
      rmSync(join(root, 'data/planner.db'));
      mkdirSync(join(root, 'data/planner.db'));
    }, /unfinished setup holds work/);
    // Any start file outside the folder names a home that can have started.
    for (const host of [deps, mac])
      for (const { path, inside_home } of start_files(host.system)) {
        if (inside_home) continue;
        write(path);
        await refused(() => {}, /has a start file/, again, host);
        rmSync(path);
      }
    // The power went before the mark. A look in the Finder adds a file of its own.
    for (const names of [[], [UNFINISHED_FILE + '.new', '.DS_Store']]) {
      rmSync(request.root, { recursive: true, force: true });
      mkdirSync(request.root);
      for (const name of names) writeFileSync(join(request.root, name), '');
      await assert.rejects(install_home(request, deps), /already exists/);
      await install_home(again, deps);
      for (const path of [command, start_file, f.unit]) rmSync(path);
    }
    // A link in place of the folder is not followed.
    restore();
    const elsewhere = join(f.base, 'elsewhere');
    renameSync(request.root, elsewhere);
    symlinkSync(elsewhere, request.root);
    await assert.rejects(install_home(again, deps), /already exists/);
    assert(existsSync(join(elsewhere, 'app/sealed')));
    rmSync(request.root);

    restore();
    // The job files inside the folder start nothing, and they go away with it.
    for (const { path, inside_home, update_job } of start_files('darwin'))
      if (inside_home && !update_job) write(path);
    file('.DS_Store')(request.root);
    file('data/.DS_Store')(request.root);
    const on_disk: unknown[] = [];
    disk.forced = () =>
      on_disk.push({
        mark: existsSync(join(request.root, UNFINISHED_FILE)),
        machine: existsSync(join(request.root, 'machine/runtime')),
        starts: readdirSync(f.account).includes('home.plist'), // the link has no target here
      });
    assert.equal(await install_home(again, mac), `http://127.0.0.1:${request.port}`);
    disk.forced = () => {};
    assert(!existsSync(join(request.root, 'agents')));
    assert.deepEqual(on_disk, [
      { mark: true, machine: true, starts: false },
      { mark: false, machine: true, starts: true },
    ]);
    assert(!existsSync(join(request.root, UNFINISHED_FILE)), 'a complete home has no mark');
    assert(existsSync(command));
    assert.equal(readFileSync(join(request.root, 'data/planner.db'), 'utf8'), 'new database');
    assert.equal(
      readFileSync(f.foreign, 'utf8'),
      'existing account data',
      'a link inside is not followed',
    );
    await assert.rejects(install_home(again, { ...deps }), /already exists/);
  } finally {
    await f.close();
  }
});

test('an expired cleanup observer retains descriptor custody through the actual delayed stop', async () => {
  const f = await fixture(),
    cleanup_abort = new AbortController();
  const original_timeout = AbortSignal.timeout;
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((milliseconds) =>
      milliseconds === HOME_CLEANUP_TIMEOUT_SECONDS * 1000
        ? cleanup_abort.signal
        : original_timeout(milliseconds),
    );
  const admitted = Promise.withResolvers<void>(),
    hold = Promise.withResolvers<void>();
  let checked_after_observer = false;
  const service = {
    ...f.service,
    async stop(_scope: unknown, assert_owned: (path: string) => Promise<void>) {
      admitted.resolve();
      await hold.promise;
      await assert_owned(f.unit);
      checked_after_observer = true;
    },
  };
  let retained: HomeCleanupUnsettled | undefined;
  try {
    const result = install_home(f.request, { ...f.deps, service: async () => service });
    const rejected = assert.rejects(result, (error: unknown) => {
      assert(error instanceof HomeCleanupUnsettled);
      retained = error;
      return true;
    });
    await admitted.promise;
    cleanup_abort.abort(new Error('scripted cleanup deadline'));
    await rejected;
    assert(existsSync(join(f.request.root, 'app/sealed')));
    hold.resolve();
    await assert.rejects(retained!.settled, /scripted cleanup deadline/);
    assert(checked_after_observer);
    assert(existsSync(f.unit));
  } finally {
    hold.resolve();
    timeout.mockRestore();
    await f.close();
  }
});

test('shared health requires exact ready identity for homes while retaining the update default', async () => {
  // The real HTTP boundary proves ready is read from decoded health, not merely a mock return.
  const started = performance.now();
  let body: unknown = { app_sha: 'c'.repeat(40), ready: true };
  const actors: (string | string[] | undefined)[] = [];
  const server = http_server(async (request, response) => {
    actors.push(request.headers['x-plan-actor']);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/health`,
      sha = 'b'.repeat(40),
      signal = new AbortController().signal;
    await assert.rejects(check_home_port(address.port), /busy/);
    assert.equal(await healthy(url, sha, 0, signal, {}, true), false);
    body = { app_sha: sha, ready: false };
    assert.equal(await healthy(url, sha, 0, signal, {}, true), false);
    assert.equal(await healthy(url, sha, 0, signal), true);
    body = { app_sha: sha, ready: true };
    assert.equal(await healthy(url, sha, 0, signal, {}, true), true);
    assert.equal(await healthy(url, sha, 0, signal, {}, true, 'unattributed'), true);
    assert.equal(actors.at(-1), 'unattributed');
    assert(actors.slice(0, -1).every((actor) => actor === undefined));
    body = { app_sha: sha, ready: true, prepared_attempt_id: 'previous' };
    assert.equal(await healthy(url, sha, 0, signal, {}, false, undefined, 'current'), false);
    body = { app_sha: sha, ready: true, prepared_attempt_id: 'current' };
    assert.equal(await healthy(url, sha, 0, signal, {}, false, undefined, 'current'), true);
  } finally {
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
    console.log(
      `home-health-boundary seconds=${((performance.now() - started) / 1000).toFixed(3)}`,
    );
  }
});

test('a slowly streaming health response cannot extend the trial deadline', async () => {
  const server = http_server((_request, response) => {
    const tick = setInterval(() => response.write(' '), 10);
    response.once('close', () => clearInterval(tick));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    assert.equal(
      await healthy(
        `http://127.0.0.1:${address.port}/api/health`,
        'a'.repeat(40),
        0.15,
        new AbortController().signal,
      ),
      false,
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 3000);
