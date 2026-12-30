import { PlannerError } from '../core/contracts.ts';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import type { HomeGitHubAccess } from '../github/access.ts';
import { private_entry } from './private_entry.ts';
import { archive_files, type ImportFile } from './import_files.ts';

export type SkillGitHub = Pick<HomeGitHubAccess, 'read_skill_archive'>;
const unavailable =
  'Regular Staff cannot open this link. If it is private, connect a GitHub account with access first.';

export async function github_files(
  github: SkillGitHub | undefined,
  link: string,
): Promise<ImportFile[]> {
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
    const { status, bytes } = await github.read_skill_archive(owner + '/' + repo, ref);
    if (status === 404) continue;
    if (status !== 200 || !bytes) throw new PlannerError('validation', unavailable);
    const folder = parts.slice(count);
    if (folder.some((name) => private_entry(name, true)))
      throw new PlannerError('validation', 'Choose a skill outside hidden or synced folders.');
    const files = await archive_files(bytes);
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
  throw new PlannerError('validation', unavailable);
}
