/**
 * The release check for the agents that a release no longer carries. In an empty account, the sealed
 * release installs each one from its vendor and starts it the way a conversation does. Without a
 * login, nothing is sent to a model.
 */
import '../../core/take_settings.ts';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = realpathSync(process.argv[2]!);
const sealed = <T>(path: string): Promise<T> =>
  import(pathToFileURL(join(root, 'server', path)).href) as Promise<T>;
const { BUILT_IN_MANIFESTS } = await sealed<typeof import('../../drivers/built_in_manifests.ts')>(
  'drivers/built_in_manifests.ts',
);
const { SubprocessBackendProbeEnvironment } = await sealed<
  typeof import('../../conversation/snapshot/environment.ts')
>('conversation/snapshot/environment.ts');
const { parse_version } = await sealed<
  typeof import('../../conversation/snapshot/logic/versions.ts')
>('conversation/snapshot/logic/versions.ts');
const { create_machine_adapter_host, load_executor_drivers } = await sealed<
  typeof import('../../executor/machine/adapters.ts')
>('executor/machine/adapters.ts');
const { create_worker_supervision_runtime } = await sealed<
  typeof import('../../worker_supervision/composition.ts')
>('worker_supervision/composition.ts');
const { RECORD_ROOT_ENV } = await sealed<typeof import('../../worker_supervision/config.ts')>(
  'worker_supervision/config.ts',
);
const { ChildProcesses } = await sealed<typeof import('../../lifecycle/owned_processes.ts')>(
  'lifecycle/owned_processes.ts',
);
const { OneShotChildren } = await sealed<typeof import('../../lifecycle/one_shot_children.ts')>(
  'lifecycle/one_shot_children.ts',
);
const { ConversationAccess, ResolvedConversationStart, WorkspacePathPolicy } = await sealed<
  typeof import('../../conversation/contracts.ts')
>('conversation/contracts.ts');

const INSTALL_SECONDS = 300;
// Standard output holds only the report.
console.debug = console.info = console.log = console.error;
const account = realpathSync(process.cwd());
// As in an installed home, the release's own Node is the only one.
process.env.PATH = [join(root, 'node/bin'), process.env.PATH].join(delimiter);
// The app records each agent process here, so that a restart can stop it.
process.env[RECORD_ROOT_ENV] = join(account, 'worker-processes');
const processes = new ChildProcesses();
const one_shot_children = new OneShotChildren(processes);
const machine = new SubprocessBackendProbeEnvironment(one_shot_children);
const host = create_machine_adapter_host({
  drivers: await load_executor_drivers(),
  executor_root: join(account, 'machine'),
  panels_server_url: 'http://127.0.0.1:9',
  executable_path: (name) => machine.executable_path(name),
  child_processes: processes,
  one_shot_children,
  worker_supervision: create_worker_supervision_runtime({ one_shot_children }),
});
const no_file = (): never => {
  throw new Error('The release check sends no file');
};
const versions: Record<string, string> = {};
for (const { driver_kind, manifest } of BUILT_IN_MANIFESTS) {
  if (!manifest.install?.release_check) continue;
  const { name } = manifest.executable;
  assert.equal(machine.executable_path(name), null, `The test account already has ${name}`);
  const installed = await machine.install_bundled(name, manifest.account_install!, null, {
    timeout_seconds: INSTALL_SECONDS,
  });
  assert.equal(installed.exit_code, 0, installed.standard_error + installed.standard_output);
  const executable = machine.executable_path(name);
  assert(
    executable !== null && executable.startsWith(account + '/'),
    `${name} is not in the test account`,
  );
  const answer = await machine.run([executable, '--version'], { timeout_seconds: 30 });
  const version = parse_version(answer.standard_output);
  assert(version, `${name} gives no version`);
  const start = new ResolvedConversationStart({
    conversation_id: 'release-check-' + driver_kind,
    backend_key: host.drivers.find((driver) => driver.driver_kind === driver_kind)!.instance_id,
    model: '',
    reasoning_effort: null,
    role_materials: null,
    workspace_folder: account,
    workspace_path_policy: WorkspacePathPolicy.absolute,
    access: ConversationAccess.full,
  });
  const child = host.factory(start)({
    resolved_start: start,
    event_sink: { report: async () => {} },
    message_files: { keep: no_file, read: no_file, media_type_of: no_file, path_of: no_file },
  });
  await child.start(start, { vendor_session_cursor: null });
  await child.stop();
  const login = await machine.run([executable, ...manifest.status_recipe.identity_arguments!], {
    timeout_seconds: 30,
  });
  assert.notEqual(login.exit_code, 0, `${name} has a login in an empty account`);
  versions[name] = version;
}
process.stdout.write(JSON.stringify(versions) + '\n', () => process.exit(0));
