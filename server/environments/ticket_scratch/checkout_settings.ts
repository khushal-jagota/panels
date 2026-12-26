/** Git with settings that Regular Staff copies from a checkout: only the ones that it knows. */
import * as files from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { GitResult } from './contracts.ts';

const COPIED = new Set([
  ...[
    ...['repositoryformatversion', 'filemode', 'ignorecase', 'precomposeunicode', 'symlinks'],
    ...['autocrlf', 'eol', 'safecrlf', 'logallrefupdates', 'sharedrepository'],
    ...['sparsecheckout', 'sparsecheckoutcone', 'excludesfile', 'attributesfile'],
  ].map((name) => `core.${name}`),
  ...[
    ...['objectformat', 'compatobjectformat', 'refstorage', 'partialclone'],
    ...['preciousobjects', 'relativeworktrees'],
  ].map((name) => `extensions.${name}`),
  'index.sparse',
]);
const COPIED_OF_EACH = {
  remote: new Set(['url', 'pushurl', 'fetch', 'tagopt', 'prune', 'promisor', 'partialclonefilter']),
  branch: new Set(['remote', 'merge']),
};
/** What `git lfs install --local` writes. */
const GIT_LFS = new Map([
  ['filter.lfs.clean', ['git-lfs clean -- %f']],
  ['filter.lfs.smudge', ['git-lfs smudge -- %f', 'git-lfs smudge --skip -- %f']],
  ['filter.lfs.process', ['git-lfs filter-process', 'git-lfs filter-process --skip']],
  ['filter.lfs.required', ['true']],
]);
const FIXED = [
  ...['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'protocol.ext.allow=never'],
  ...['submodule.recurse=false', 'status.submoduleSummary=false'],
  // Such a job continues after the call, when the folder with the copy is gone.
  ...['gc.auto=0', 'maintenance.auto=false'],
];
/** A repository inside the checkout has settings of its own. */
const OPTIONS_OF_COMMAND: Readonly<Record<string, readonly string[]>> = {
  diff: ['--ignore-submodules=dirty'],
  status: ['--ignore-submodules=dirty'],
  fetch: ['--no-recurse-submodules'],
  // Without `--quiet` it also lists the changes.
  switch: ['--quiet', '--no-recurse-submodules'],
};

const { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } = files;
type Setting = readonly [key: string, value: string | null];
export type RunGit = (
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
  input?: string,
) => Promise<GitResult>;

const absent = (error: unknown): null => {
  if (['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) return null;
  throw error;
};
const parts = (key: string): [section: string, subsection: string | null, name: string] => {
  const first = key.indexOf('.'),
    last = key.lastIndexOf('.');
  return [
    key.slice(0, first),
    first === last ? null : key.slice(first + 1, last),
    key.slice(last + 1),
  ];
};
function is_copied([key, value]: Setting): boolean {
  if (COPIED.has(key)) return true;
  if (GIT_LFS.has(key)) return value !== null && GIT_LFS.get(key)!.includes(value);
  const [section, subsection, name] = parts(key);
  return (
    subsection !== null &&
    (section === 'remote' || section === 'branch') &&
    COPIED_OF_EACH[section].has(name)
  );
}
const quoted = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const written = (settings: readonly Setting[]): string =>
  settings
    .map(([key, value]) => {
      const [section, subsection, name] = parts(key);
      const title = subsection === null ? section : `${section} ${quoted(subsection)}`;
      const text = value === null ? '' : ` = ${quoted(value).replaceAll('\n', '\\n')}`;
      return `[${title}]\n${name}${text}\n`;
    })
    .join('');

/** Null when the folder has no repository. Git looks in the folders above it too, this does not. */
async function repository_in(directory: string) {
  const link = join(directory, '.git');
  const entry = await stat(link).catch(absent);
  let git_directory: string;
  if (entry?.isDirectory()) git_directory = link;
  else if (entry?.isFile()) {
    const target = /^gitdir: (.+?)\s*$/.exec(await readFile(link, 'utf8'))?.[1];
    if (target === undefined) return null;
    git_directory = resolve(directory, target);
  } else {
    for (const name of ['HEAD', 'objects', 'refs'])
      if (!(await stat(join(directory, name)).catch(absent))) return null;
    git_directory = directory;
  }
  const common = await readFile(join(git_directory, 'commondir'), 'utf8').catch(absent);
  const shared = common === null ? git_directory : resolve(git_directory, common.trim());
  if (!(await stat(shared).catch(absent))?.isDirectory()) return null;
  return {
    git_directory: await realpath(git_directory),
    shared: await realpath(shared),
    bare: git_directory === directory,
  };
}
/** The command comes after `-c name=value` pairs. */
function command_at(args: readonly string[]): number {
  let at = 0;
  while (args[at] === '-c') at += 2;
  return at;
}
function with_command_options(args: readonly string[]): string[] {
  const at = command_at(args);
  const options = OPTIONS_OF_COMMAND[args[at] ?? ''] ?? [];
  const rest = args.slice(at + 1).filter((arg) => !arg.startsWith('--ignore-submodules'));
  return [...args.slice(0, at + 1), ...options, ...rest];
}

export async function git_with_copied_settings(
  directory: string,
  args: readonly string[],
  input: string | undefined,
  run: RunGit,
): Promise<GitResult> {
  const own = await realpath(await mkdtemp(join(tmpdir(), 'regular-staff-git-')));
  const outside = { GIT_CEILING_DIRECTORIES: dirname(own) };
  const fixed = FIXED.flatMap((setting) => ['-c', setting]);
  const read = async (file: string): Promise<Setting[] | GitResult> => {
    if (!(await stat(file).catch(absent))) return [];
    const listed = await run(
      ['-C', own, 'config', '--file', file, '--no-includes', '--list', '-z'],
      outside,
    );
    if (listed.returncode) return listed;
    return listed.stdout
      .split('\0')
      .filter(Boolean)
      .map((line): Setting => {
        const end = line.indexOf('\n');
        return end < 0 ? [line, null] : [line.slice(0, end), line.slice(end + 1)];
      });
  };
  try {
    const command = args[command_at(args)];
    const makes_one = command === 'clone' || command === 'init';
    const repository = makes_one ? null : await repository_in(directory);
    if (repository === null) return await run(['-C', own, ...fixed, ...args], outside, input);
    const { git_directory, shared, bare } = repository;
    const settings: Setting[] = [];
    for (const file of new Set([join(shared, 'config'), join(git_directory, 'config.worktree')])) {
      const found = await read(file);
      if (!Array.isArray(found)) return found;
      settings.push(...found.filter(is_copied));
    }
    settings.push(['core.bare', String(bare)]);
    // The same last name, because Git takes the folder of a checkout from it.
    const copy = join(own, basename(shared));
    await mkdir(copy);
    await writeFile(join(copy, 'config'), written(settings));
    for (const name of command === 'worktree' ? ['logs', 'worktrees'] : ['logs'])
      await mkdir(join(shared, name), { recursive: true });
    const left_out = new Set(['config', 'config.worktree', 'hooks']);
    // Git takes this HEAD for one more checkout, which then holds the branch of this one.
    if (command !== 'worktree' && git_directory === shared) left_out.add('HEAD');
    for (const name of new Set([...(await readdir(shared)), 'packed-refs']))
      if (!left_out.has(name)) await symlink(join(shared, name), join(copy, name));
    const result = await run(
      ['-C', directory, ...fixed, ...with_command_options(args)],
      {
        ...outside,
        GIT_DIR: git_directory,
        GIT_COMMON_DIR: copy,
        ...(bare ? {} : { GIT_WORK_TREE: directory }),
      },
      input,
    );
    if (command === 'switch' && !result.returncode) {
      const changed = await read(join(copy, 'config'));
      if (Array.isArray(changed)) await keep_upstream(changed);
    }
    if (command === 'worktree') await name_shared_folder(shared, copy);
    const real = (text: string) => text.replaceAll(own, () => dirname(shared));
    return { ...result, stdout: real(result.stdout), stderr: real(result.stderr) };

    /** A switch to a branch of origin records it as the upstream. */
    async function keep_upstream(changed: readonly Setting[]): Promise<void> {
      const file = join(shared, 'config');
      if (!(await lstat(file)).isFile()) return;
      const before = new Map(settings);
      for (const [key, value] of changed)
        if (key.startsWith('branch.') && value !== null && before.get(key) !== value)
          await run(['-C', own, 'config', '--file', file, '--replace-all', key, value], outside);
    }
  } finally {
    await rm(own, { recursive: true, force: true });
  }
}
/** A new linked checkout names the folder that Git had for this call. */
async function name_shared_folder(shared: string, copy: string): Promise<void> {
  for (const name of await readdir(join(shared, 'worktrees'))) {
    const link = await readFile(join(shared, 'worktrees', name, 'gitdir'), 'utf8').catch(absent);
    if (link === null) continue;
    const file = resolve(shared, 'worktrees', name, link.trim());
    const text = await readFile(file, 'utf8').catch(absent);
    if (text?.startsWith(`gitdir: ${copy}/`))
      await writeFile(
        file,
        text.replace(copy, () => shared),
      );
  }
}
