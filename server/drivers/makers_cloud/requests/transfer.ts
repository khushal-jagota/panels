import { mkdtemp, readFile, rm, writeFile, open, rename, realpath, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { answer_project, ANSWERS } from '../answers.ts';
import { check_paths, NAME } from './files.ts';
import type { RequestsOptions } from './run.ts';
import type { Outcome } from './read.ts';

// GitHub refuses large blobs. Numbered parts keep even movies out of the text channel.
const PART = 50 * 1024 * 1024;
const part = (n: number) => 'part' + String(n).padStart(8, '0');
class TransferError extends Error {}

export function transfers({ run, folder, artifacts, transfer_prefix = '' }: RequestsOptions) {
  const ref = (id: string) => 'refs/heads/' + transfer_prefix + 'files-' + id;
  const project = answer_project(run);
  const pending = join(folder, 'transfers');
  async function remote() {
    const problem = await project.not_private({ make: true });
    if (problem) return { problem };
    return { url: `https://github.com/${await project.answers_owner()}/${ANSWERS}.git` };
  }
  async function with_git(
    work: (dir: string, git: (...args: string[]) => Promise<string>) => Promise<Outcome>,
  ): Promise<Outcome> {
    const dir = await mkdtemp(join(folder, 'transfer-'));
    const git = async (...args: string[]) => {
      // Fetch and push need the account's credential helper. Local work must not sign commits or run personal hooks.
      const environment =
        args[0] === 'fetch' || args[0] === 'push'
          ? undefined
          : {
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_CONFIG_COUNT: '0',
              GIT_CONFIG_PARAMETERS: '',
              GIT_TEMPLATE_DIR: '',
            };
      const result = await run('git', ['-C', dir, '-c', 'core.autocrlf=false', ...args], {
        environment,
      });
      if (result.code !== 0)
        throw new TransferError(
          'Refused: Git could not run ' +
            args[0] +
            ' for the transfer. Check access to ' +
            ANSWERS +
            '.',
        );
      return result.stdout.trim();
    };
    try {
      await git('init', '-q');
      return await work(dir, git);
    } catch (error) {
      if (error instanceof TransferError) return error.message;
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  async function upload(name: string, id: string, before: () => Promise<void>): Promise<Outcome> {
    if (!NAME.test(name)) return 'Refused: use a simple file name.';
    await before();
    const target = await remote();
    if (!target.url) return 'Refused: ' + target.problem;
    await mkdir(pending, { recursive: true });
    await writeFile(join(pending, id), name);
    return `Use a new empty directory outside your project. Set FILE to the absolute source path. Run:
git init -q && (split -b ${PART} -d -a 8 "$FILE" part && { test -s "$FILE" || touch part00000000; }) && git -c core.autocrlf=false add -f part* && git -c user.name=Worker -c user.email=worker@example.invalid commit -qm transfer && git push ${target.url} HEAD:${ref(id)} && git rev-parse HEAD
Then request file receive ${id} COMMIT with the full commit ID. Never push to the work project.`;
  }
  async function receive(
    id: string,
    commit: string,
    before: () => Promise<void>,
  ): Promise<Outcome> {
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9]{40}$/.test(commit))
      return 'Refused: give the transfer ID and full commit.';
    const name = await readFile(join(pending, id), 'utf8');
    if (!NAME.test(name)) return 'Refused: unknown file.';
    const target = await remote();
    if (!target.url) return 'Refused: ' + target.problem;
    return with_git(async (dir, git) => {
      await git('fetch', '--no-tags', '--depth=1', target.url, ref(id));
      if ((await git('rev-parse', 'FETCH_HEAD')) !== commit)
        return 'Refused: another commit arrived.';
      const rows = (await git('ls-tree', commit)).split('\n');
      if (rows.some((row, n) => !row.startsWith('100644 blob ') || row.split('\t')[1] !== part(n)))
        return 'Refused: expected numbered file parts.';
      await git('restore', '--source=' + commit, '--worktree', '--', '.');
      const path = join(dir, 'received');
      const out = await open(path, 'wx');
      try {
        for (const n of rows.keys()) await out.writeFile(await readFile(join(dir, part(n))));
      } finally {
        await out.close();
      }
      if (/\.(?:html?|css|svg|md)$/i.test(name)) {
        const problem = await check_paths(await readFile(path, 'utf8'), artifacts);
        if (problem) return 'Refused: ' + problem;
      }
      await before();
      const destination = join(await realpath(artifacts), name);
      await rename(path, destination);
      const deleted = await git(
        'push',
        '--force-with-lease=' + ref(id) + ':' + commit,
        target.url,
        ':' + ref(id),
      ).catch(() => null);
      return {
        did:
          'Saved artifacts/' +
          name +
          '.' +
          (deleted === null ? ' The transfer branch remains in ' + ANSWERS + '.' : ''),
      };
    });
  }
  async function received(id: string, before: () => Promise<void>): Promise<Outcome> {
    if (!/^[a-f0-9-]{36}$/.test(id)) return 'Refused: give the download ID.';
    const saved = join(pending, 'download-' + id);
    const commit = await readFile(saved, 'utf8');
    const target = await remote();
    if (!target.url) return 'Refused: ' + target.problem;
    return with_git(async (_, git) => {
      await before();
      await git('push', '--force-with-lease=' + ref(id) + ':' + commit, target.url, ':' + ref(id));
      await rm(saved);
      return { did: 'Removed the download branch.' };
    });
  }
  async function download(path: string, id: string, before: () => Promise<void>): Promise<Outcome> {
    await before();
    const target = await remote();
    if (!target.url) return 'Refused: ' + target.problem;
    return with_git(async (dir, git) => {
      const input = await open(path, 'r');
      try {
        const buffer = Buffer.allocUnsafe(PART);
        for (let n = 0; ; n++) {
          const { bytesRead } = await input.read(buffer);
          if (!bytesRead && n) break;
          await writeFile(join(dir, part(n)), buffer.subarray(0, bytesRead));
          if (!bytesRead) break;
        }
      } finally {
        await input.close();
      }
      await git('add', '-f', '--', 'part*');
      await git(
        '-c',
        'user.name=Worker',
        '-c',
        'user.email=worker@example.invalid',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'transfer',
      );
      const commit = await git('rev-parse', 'HEAD');
      await before();
      await mkdir(pending, { recursive: true });
      await writeFile(join(pending, 'download-' + id), commit);
      await git('push', target.url, 'HEAD:' + ref(id));
      return `In a new empty directory outside your project run:
git init -q && git fetch --no-tags --depth=1 ${target.url} ${ref(id)} && test "$(git rev-parse FETCH_HEAD)" = ${commit} && git -c core.autocrlf=false restore --source=FETCH_HEAD --worktree -- . && cat part* > received
Use received as your file. After saving it, request file received ${id} so the home deletes the transfer branch.`;
    });
  }
  return { upload, receive, download, received };
}
