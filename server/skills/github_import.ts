import { PlannerError } from '../core/contracts.ts';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import type { HomeGitHubAccess } from '../github/access.ts';
import { private_entry } from './private_entry.ts';
import type { ImportFile } from './import_files.ts';

export type SkillGitHub = Pick<HomeGitHubAccess, 'read_skill_object'>;
const unavailable =
  'Regular Staff cannot open this link. If it is private, connect a GitHub account with access first.';

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size: number;
}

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
  const read = async (object: string) => {
    const answer = await github.read_skill_object(owner + '/' + repo, object);
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw new PlannerError('validation', unavailable);
    return JSON.parse(answer.text);
  };
  const parts = tail ? tail.split('/').map(decodeURIComponent) : ['HEAD'];
  if (
    parts.some(
      (part) => !part || part === '.' || part === '..' || without_known_keys(part) !== part,
    )
  )
    throw new PlannerError('validation', 'Check the GitHub link.');
  if (kind === 'blob' && parts.pop() !== 'SKILL.md')
    throw new PlannerError('validation', 'Choose a link to SKILL.md or its folder.');
  let tree: TreeEntry[] | undefined;
  let prefix = '';
  // A slash can be part of the branch name.
  for (let count = 1; count <= parts.length; count++) {
    const ref = parts.slice(0, count).join('/');
    const result = await read('trees/' + encodeURIComponent(ref) + '?recursive=1');
    if (!result) continue;
    if (result.truncated)
      throw new PlannerError(
        'validation',
        'GitHub returned an incomplete file list. Choose a skill archive instead.',
      );
    if (parts.slice(count).some(private_entry))
      throw new PlannerError('validation', 'Choose a skill outside hidden or private folders.');
    prefix = parts.slice(count).join('/');
    if (prefix) prefix += '/';
    tree = result.tree;
    break;
  }
  if (!tree) throw new PlannerError('validation', unavailable);
  if (
    kind === 'blob' &&
    !tree.some(
      (item) => item.path === prefix + 'SKILL.md' && item.type === 'blob' && item.mode !== '120000',
    )
  )
    throw new PlannerError('validation', 'GitHub did not find this SKILL.md. Check the link.');
  return tree
    .filter((item) => item.type !== 'tree' && item.path.startsWith(prefix))
    .map((item) => ({
      path: item.path.slice(prefix.length),
      size: item.size,
      link: item.mode === '120000' || item.type !== 'blob',
      executable: item.mode === '100755',
      async read() {
        const blob = await read('blobs/' + item.sha);
        if (blob?.encoding !== 'base64') throw new PlannerError('validation', unavailable);
        return Buffer.from(blob.content, 'base64');
      },
    }));
}
