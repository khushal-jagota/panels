import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { COMMANDS_FROM_SOURCE } from '../bundled_command.ts';
import { write_app_entrypoints } from '../entrypoints.ts';

const run = promisify(execFile);
const server = join(import.meta.dirname, '../../..');
const bundle = 'server/cli/bundled_command.mjs';

/** A released command runs from its bundle or its source, and answers the same. */
export async function a_released_command_answers_as_its_source() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'panels bundled-')));
  try {
    await cp(server, join(root, 'server'), {
      recursive: true,
      filter: (path) => !['node_modules', 'tests'].includes(basename(path)),
    });
    const execution = {
      child_processes: new ChildProcesses(),
      deadline: null,
      signal: new AbortController().signal,
    };
    const write = () =>
      write_app_entrypoints(
        root,
        'a'.repeat(40),
        { public_cli_entrypoint: 'server/cli/main.ts' },
        execution,
      );
    // The build refuses a link out of its folder, so it gets copies of what the bundle needs.
    const packages = await realpath(join(server, 'node_modules')),
      released_packages = join(root, 'server/node_modules');
    for (const name of [
      'esbuild',
      '@esbuild',
      'commander',
      'ajv',
      'fast-deep-equal',
      'fast-uri',
      'json-schema-traverse',
      'yaml',
      'graphql',
      'uqr',
    ])
      await cp(await realpath(join(packages, name)), join(released_packages, name), {
        recursive: true,
      });
    await write();
    await mkdir(join(root, 'node/bin'), { recursive: true });
    await symlink(process.execPath, join(root, 'node/bin/node'));
    await rm(released_packages, { recursive: true });
    await symlink(packages, released_packages);
    const manifest = JSON.stringify({ format: 'sample', app_sha: 'a'.repeat(40) }, null, 2);
    await writeFile(join(root, 'manifest.json'), manifest);
    const environment = {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:1',
    };
    const refused = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) =>
      run(file, args, { env }).then(
        () => expect.fail('the command must fail'),
        ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
      );
    const released = join(root, 'bin/panels'),
      source = join(server, 'cli/main.ts'),
      read = ['ticket', 'show', 't_sample', 'recap'];
    const machine = { ...environment, REGULAR_STAFF_EXECUTOR_ROOT: join(root, 'machine') };
    const expected = [
      await run(process.execPath, [source, '--help'], { env: environment }),
      await refused(process.execPath, [source, ...read], environment),
      await refused(process.execPath, [source, ...read], machine),
    ];
    const answers = async () => [
      await run(released, ['--help'], { env: environment }),
      await refused(released, read, environment),
      await refused(released, read, machine),
    ];
    expect(await answers()).toEqual(expected);

    // Each fallback is correct but slow, so break the source to prove which of the two ran.
    const source_path = join(root, 'server/cli/commands.ts');
    const source_text = await readFile(source_path, 'utf8');
    const from_source = async (args: readonly string[]) => {
      await writeFile(source_path, `throw new Error('ran from the source');\n${source_text}`);
      const { stderr } = await run(released, args, { env: environment }).catch((error) => error);
      await writeFile(source_path, source_text);
      return String(stderr).includes('ran from the source');
    };
    expect(await from_source(['--help'])).toBe(false);
    expect(await from_source(['ticket', '--help'])).toBe(false);
    for (const command of [...COMMANDS_FROM_SOURCE, '--unknown'])
      expect(await from_source([command, '--help']), command).toBe(true);

    const bundle_path = join(root, bundle);
    const bytes = await readFile(bundle_path);
    const other_build = Buffer.concat([bytes, Buffer.from('\nthrow new Error("other build");')]);
    for (const change of [
      () => rm(bundle_path),
      () => writeFile(bundle_path, bytes.subarray(0, bytes.length / 2)),
      () => writeFile(bundle_path, other_build),
    ]) {
      await change();
      expect(await answers()).toEqual(expected);
      expect(await from_source(['--help'])).toBe(true);
    }
    // This Node cannot load a bundle that matches its digest.
    const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
    const wrapper = await readFile(released, 'utf8');
    const unloadable = "import { missing } from 'node:fs';\n";
    await writeFile(bundle_path, unloadable);
    await writeFile(released, wrapper.replace(digest(bytes), digest(unloadable)));
    expect(await answers()).toEqual(expected);
    await writeFile(bundle_path, bytes);
    await writeFile(released, wrapper);

    await writeFile(join(root, 'manifest.json'), manifest.replace('aaaa', 'aaaA'));
    for (const command of ['ticket', 'serve'])
      expect(await refused(released, [command, '--help'], environment)).toMatchObject({
        code: 1,
        stdout: '',
        stderr: expect.stringContaining('Invalid application revision'),
      });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
