import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { LINUX_EXECUTOR } from '../contracts.ts';
import { write_app_entrypoints } from '../entrypoints.ts';

const run = promisify(execFile);
const server = join(import.meta.dirname, '../../..');
const pack = 'server/cli/stripped_source.json';

/** A released command runs from the stripped source and answers as the source does. */
export async function a_released_command_answers_as_its_source() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'panels stripped-')));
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
    const entrypoint = { public_cli_entrypoint: 'server/cli/main.ts' };
    await write_app_entrypoints(root, 'a'.repeat(40), entrypoint, execution, LINUX_EXECUTOR);
    await symlink(await realpath(join(server, 'node_modules')), join(root, 'server/node_modules'));
    const manifest = JSON.stringify({ format: 'sample', app_sha: 'a'.repeat(40) }, null, 2);
    await writeFile(join(root, 'manifest.json'), manifest);
    const environment = {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      PLAN_SERVER_URL: 'http://127.0.0.1:1',
    };
    const refused = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) =>
      run(file, args, { env }).then(
        () => expect.fail('the command must fail'),
        ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
      );
    const released = join(root, 'bin/panels'),
      source = join(server, 'cli/main.ts'),
      read = ['ticket', 'show', 't_sample', 'recap'];
    const machine = { ...environment, PLAN_EXECUTOR_ROOT: join(root, 'machine') };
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

    // Without its pack the command is correct but slow, so prove that Node reads the pack.
    const path = join(root, 'server/cli/work_commands.ts');
    const text = await readFile(path, 'utf8');
    await writeFile(path, 'throw new Error("Node read the TypeScript file");\n');
    expect(await answers()).toEqual(expected);
    await writeFile(path, text);
    const { ['server/cli/work_commands.ts']: _, ...rest } = JSON.parse(
      await readFile(join(root, pack), 'utf8'),
    ) as Record<string, string>;
    await writeFile(join(root, pack), JSON.stringify(rest));
    expect(await answers()).toEqual(expected);

    await writeFile(join(root, 'manifest.json'), manifest.replace('aaaa', 'aaaA'));
    expect(await refused(released, ['--help'], environment)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'Invalid application revision\n',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
