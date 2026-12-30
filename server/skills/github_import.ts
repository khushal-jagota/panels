import { PlannerError } from '../core/contracts.ts';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import type { HomeGitHubAccess } from '../github/access.ts';
import { private_entry } from './private_entry.ts';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { zip_files, type ImportFile } from './import_files.ts';

export type SkillGitHub = Pick<HomeGitHubAccess, 'read_skill_archive'>;
const unavailable =
  'Regular Staff cannot open this link. If it is private, connect a GitHub account with access first.';

export interface GitHubArchive {
  path: string;
  folder: string[];
  kind: string | undefined;
}
export async function github_archive(
  github: SkillGitHub | undefined,
  link: string,
  cleanup: AsyncDisposableStack,
): Promise<GitHubArchive> {
  const match =
    /^(?:https:\/\/)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(tree|blob)\/([^?#]+?))?\/?(?:[?#].*)?$/i.exec(
      link.trim(),
    );
  if (
    !match ||
    match.slice(1, 3).some((part) => /^\.+$/.test(part)) ||
    without_known_keys(link) !== link
  )
    throw new PlannerError('validation', 'Use a GitHub link to a repository, folder or SKILL.md.');
  if (!github) throw new PlannerError('validation', unavailable);
  const [, owner, repo, kind, tail] = match;
  const parts = tail ? tail.split('/').map(decodeURIComponent) : ['HEAD'];
  if (
    parts.some(
      (part) => !part || part === '.' || part === '..' || without_known_keys(part) !== part,
    )
  )
    throw new PlannerError('validation', 'Check the GitHub link.');
  if (kind === 'blob' && parts.pop() !== 'SKILL.md')
    throw new PlannerError('validation', 'Choose a link to SKILL.md or its folder.');
  // A slash can be part of the branch name.
  for (let count = 1; count <= parts.length; count++) {
    const ref = parts.slice(0, count).join('/');
    const { status, stream } = await github.read_skill_archive(owner + '/' + repo, ref);
    if (status === 404) continue;
    if (status !== 200 || !stream) throw new PlannerError('validation', unavailable);
    cleanup.defer(() => {
      stream.destroy();
    });
    const folder = parts.slice(count);
    if (folder.some((name) => private_entry(name, true)))
      throw new PlannerError('validation', 'Choose a skill outside hidden or synced folders.');
    const dir = await mkdtemp(join(tmpdir(), 'skill-import-'));
    cleanup.defer(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'collection.zip');
    await pipeline(stream, createWriteStream(path, { mode: 0o600 }));
    return { path, folder, kind };
  }
  throw new PlannerError('validation', unavailable);
}
export async function github_files(
  github: SkillGitHub | undefined,
  link: string,
  cleanup: AsyncDisposableStack,
  archive?: GitHubArchive,
): Promise<ImportFile[]> {
  const { path, folder, kind } = archive ?? (await github_archive(github, link, cleanup));
  const zip = await yauzl.openPromise(path, { strictFileNames: true, autoClose: false });
  cleanup.defer(() => zip.close());
  const files = await zip_files(zip);
  // GitHub adds one enclosing directory, named for the repository and revision.
  const root = files[0]?.path.split('/')[0];
  const prefix = [root, ...folder].join('/') + '/';
  const chosen = files
    .filter((file) => file.path.startsWith(prefix))
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
  if (kind === 'blob' && !chosen.some((file) => file.path === 'SKILL.md' && !file.link))
    throw new PlannerError('validation', 'GitHub did not find this SKILL.md. Check the link.');
  return chosen;
}
