/**
 * Join a clean hosted Mac with the code of the Mac app. native_join_rehearsal.ts does the same
 * with the terminal command. The argument names one case of app_join.ts.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { request as http_request } from 'node:http';
import { createServer } from 'node:https';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { run_release_command } from '../../../environments/release/process.ts';
import { mac_installation_paths } from '../platform.ts';
import { build_mac_launcher } from '../packaging/launcher_main.ts';
import { app_join, release_answers } from './app_join.ts';

const CASES = ['join', 'stopped_join', 'question'] as const;
const chosen = CASES.find((name) => name === process.argv[2]);
assert.ok(chosen, `Name one case: ${CASES.join(', ')}`);
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run this rehearsal only on a hosted runner');
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const root = resolve(process.env.MAC_REHEARSAL_ROOT!);
const evidence = resolve(process.env.MAC_REHEARSAL_EVIDENCE!);
await mkdir(evidence, { recursive: true });
const source = fileURLToPath(new URL('../../../../', import.meta.url));
const revision = process.env.MAC_REHEARSAL_REVISION!;
assert.match(revision, /^[0-9a-f]{40}$/);
const account = userInfo();
const paths = mac_installation_paths(account.homedir);
const domain = `gui/${process.getuid!()}`;
const login = 'rehearsal@example.invalid';
const owner = new ChildProcesses();
const execution = {
  child_processes: owner,
  signal: AbortSignal.timeout(15 * 60_000),
  deadline: performance.now() / 1000 + 900,
};
const started = performance.now();
const steps: Record<string, unknown> = { case: chosen };
let command_number = 0;
const run = async (args: string[], allow_nonzero = false) => {
  const result = await run_release_command(
    args,
    { timeout_seconds: 300, environment: process.env, cwd: source, allow_nonzero: true },
    execution,
  );
  await writeFile(join(evidence, `command-${command_number++}.log`), result.stdout + result.stderr);
  if (!allow_nonzero) assert.equal(result.code, 0, result.stdout + result.stderr);
  return result;
};
const job_is_loaded = async () =>
  (
    await run_release_command(
      ['launchctl', 'print', `${domain}/${paths.job}`],
      { timeout_seconds: 30, environment: process.env, allow_nonzero: true },
      execution,
    )
  ).code === 0;

let server:
  Awaited<ReturnType<typeof import('./native_server.ts').start_native_server>> | undefined;
let home_hears = true;
let refused = 0;
let views: readonly unknown[] = [];
let stops: readonly unknown[] = [];
const requests = createWriteStream(join(evidence, 'machine-requests.jsonl'));
requests.on('error', () => {});
/** Stands in for Tailscale Serve: HTTPS, and the owner's login on each request. */
const proxy = createServer(
  {
    key: await readFile(join(root, 'tls/key.pem')),
    cert: await readFile(join(root, 'tls/cert.pem')),
  },
  (incoming, outgoing) => {
    outgoing.on('close', () =>
      requests.write(
        JSON.stringify({
          at: new Date().toISOString(),
          method: incoming.method,
          path: incoming.url?.split('?')[0],
          status: outgoing.statusCode,
        }) + '\n',
      ),
    );
    if (!server || !home_hears) {
      refused += 1;
      outgoing.writeHead(503).end();
      return;
    }
    const target = http_request(
      new URL(incoming.url!, server.address),
      { method: incoming.method, headers: { ...incoming.headers, 'tailscale-user-login': login } },
      (response) => {
        outgoing.writeHead(response.statusCode!, response.headers);
        response.pipe(outgoing);
      },
    );
    target.on('error', (error) => outgoing.destroy(error));
    incoming.on('error', (error) => target.destroy(error));
    outgoing.on('close', () => target.destroy());
    incoming.pipe(target);
  },
);

/** A join that fails deletes its own logs, so keep them while it runs. */
const keep_logs = () =>
  cp(join(paths.state, 'logs'), join(evidence, 'launch-logs'), { recursive: true }).catch(() => {});
const keeping_logs = setInterval(() => void keep_logs(), 1_000);

try {
  for (const path of [paths.install, paths.app, paths.plist, paths.state])
    await assert.rejects(lstat(path), { code: 'ENOENT' });
  await run(['launchctl', 'print', domain]);
  const launcher_app = join(root, 'launcher/Panels TypeScript.app');
  await mkdir(join(root, 'launcher'));
  await build_mac_launcher(launcher_app, '-');
  await run([
    process.execPath,
    join(source, 'server/executor/machine/packaging/publication_main.ts'),
    '--source',
    process.env.MAC_REHEARSAL_INPUTS!,
    '--node-distribution',
    resolve(process.execPath, '../..'),
    '--node-modules',
    join(process.env.MAC_REHEARSAL_INPUTS!, 'server/node_modules'),
    '--repeat-node-modules',
    join(process.env.MAC_REHEARSAL_REPEAT_INPUTS!, 'server/node_modules'),
    '--output',
    join(root, 'package'),
    '--revision',
    revision,
    '--launcher-app',
    launcher_app,
    '--run-id',
    process.env.MAC_REHEARSAL_RUN_ID!,
    '--run-attempt',
    process.env.MAC_REHEARSAL_RUN_ATTEMPT!,
  ]);
  steps.package = 'passed';

  // The app and the join use the account's own folder and shell, as on a person's Mac.
  process.env.HOME = account.homedir;
  process.env.SHELL = account.shell ?? '/bin/zsh';

  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `https://127.0.0.1:${address.port}`;
  Object.assign(process.env, {
    PLAN_EXECUTOR_ID: 'test-executor',
    PLAN_APP_SHA: revision,
    PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: login,
    PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: origin,
  });
  const { start_native_server, NATIVE_CODEX_MODEL } = await import('./native_server.ts');
  const home = await start_native_server();
  server = home;
  // Only the launchd domain needs the private certificate.
  await run(['launchctl', 'setenv', 'NODE_EXTRA_CA_CERTS', join(root, 'tls/cert.pem')]);

  // The joined machine looks for its agents first in this folder.
  const bin = join(account.homedir, '.local/bin');
  await mkdir(bin, { recursive: true });
  // Codex makes its folder at the first sign-in, and an agent does not start without it.
  await mkdir(join(account.homedir, '.codex'), { recursive: true });
  const trace = {
    UNIT17_TRACE: join(evidence, 'codex.jsonl'),
    UNIT17_CORE_PROOF: '1',
    UNIT17_CATALOG_MODEL: NATIVE_CODEX_MODEL,
  };
  const script = new URL('../../../drivers/codex/testing/scripted_app_server.ts', import.meta.url);
  await writeFile(
    join(bin, 'codex'),
    `#!${paths.node}\nObject.assign(process.env, ${JSON.stringify(trace)});\nawait import(${JSON.stringify(script.href)});\n`,
    { flag: 'wx', mode: 0o755 },
  );

  const data = join(root, 'app-data');
  await mkdir(data);
  const cases = app_join({
    build: process.env.MAC_REHEARSAL_DESKTOP!,
    data,
    origin,
    paths,
    answers: await release_answers(join(root, 'package/panels-mac-runtime.tar.gz'), root, revision),
    ask_home: (path, init) =>
      fetch(new URL(path, home.address), {
        ...init,
        headers: {
          'tailscale-user-login': login,
          ...(init?.body ? { 'content-type': 'application/json' } : {}),
        },
      }),
    machines: (name) => home.machines_named(name),
    is_present: (machine_id) => home.registry.is_present(machine_id),
    home_hears(hears) {
      home_hears = hears;
      refused = 0;
    },
    machine_was_refused: () => refused > 0,
    job_is_loaded,
    async agent_works(machine_id) {
      const turn = await home.create_turn('codex', undefined, machine_id);
      await home.turn_result(turn.conversation_id);
      await home.stop_turn(turn.conversation_id);
    },
  });
  ({ views, stops } = cases);
  steps.result = await cases[chosen]();
  await run(['codesign', '--verify', '--strict', paths.app]);
  const quiesce = await run([paths.console, 'executor', 'quiesce', '--exit-when-ready']);
  assert.equal(JSON.parse(quiesce.stdout).exit_committed, true);
  steps.passed = true;
} catch (error) {
  await writeFile(join(evidence, 'failure.txt'), String((error as Error).stack ?? error));
  if (server)
    await writeFile(
      join(evidence, 'server-state.json'),
      JSON.stringify(server.diagnostics(), null, 2) + '\n',
    ).catch(() => {});
  throw error;
} finally {
  const cleanup_errors: unknown[] = [];
  const attempt = async (step: () => Promise<unknown>) => {
    try {
      await step();
    } catch (error) {
      cleanup_errors.push(error);
    }
  };
  await attempt(() => run(['launchctl', 'bootout', `${domain}/${paths.job}`], true));
  await attempt(() => run(['launchctl', 'unsetenv', 'NODE_EXTRA_CA_CERTS'], true));
  clearInterval(keeping_logs);
  await keep_logs();
  await writeFile(join(evidence, 'stops.json'), JSON.stringify(stops, null, 2) + '\n');
  await writeFile(join(evidence, 'app-views.json'), JSON.stringify(views, null, 2) + '\n');
  owner.seal();
  await attempt(async () => {
    owner.force_kill(performance.now() / 1000 + 30);
    await owner.settled();
  });
  if (server) await attempt(() => server!.stop());
  proxy.closeAllConnections();
  if (proxy.listening)
    await attempt(
      () => new Promise<void>((yes, no) => proxy.close((error) => (error ? no(error) : yes()))),
    );
  requests.end();
  steps.seconds = (performance.now() - started) / 1000;
  if (cleanup_errors.length) {
    steps.passed = false;
    steps.cleanup_errors = cleanup_errors.map(String);
  }
  await writeFile(join(evidence, 'result.json'), JSON.stringify(steps, null, 2) + '\n');
  if (cleanup_errors.length) throw new AggregateError(cleanup_errors, 'Rehearsal cleanup failed');
}
