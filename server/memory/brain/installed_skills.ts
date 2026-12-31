import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { is_record } from '../../core/records.ts';
import { GuideNotShipped, read_skill } from '../agents/tools.ts';
import type { MemoryCommandAnswer } from '../contracts.ts';

const SECTION = 'Installed skills';

/** The package is verified before unpacking. Only index regular files in that package. */
async function installed_files(root: string) {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set('skills/' + relative(root, path), path);
  }
  return files;
}

/** GBrain routes name lookups to the shared catalog before it considers mcp.skills_dir.
 * Keep source and revision lookups entirely in that catalog. */
export async function with_installed_skills(
  root: string,
  name: string,
  input: unknown,
  answer: MemoryCommandAnswer,
): Promise<MemoryCommandAnswer> {
  if (!is_record(input) || (input.schema_version ?? 1) !== 1) return answer;
  if (name === 'get_skill') {
    if (
      !answer.is_error ||
      typeof input.name !== 'string' ||
      Object.keys(input).some((key) => key !== 'name' && key !== 'schema_version')
    )
      return answer;
    const guide = input.name.startsWith('docs/');
    const asset = input.name.startsWith('skills/') && !input.name.endsWith('/SKILL.md');
    if (!asset && !guide && input.name.includes('/')) return answer;
    // The shared catalog accepts names only. A path is never a revision request.
    let code: unknown;
    try {
      code = JSON.parse(answer.text)?.code;
    } catch {
      return answer;
    }
    if (code !== 'skill_not_found' && !((asset || guide) && code === 'invalid_params'))
      return answer;
    if (guide) {
      try {
        return { text: await read_skill(root, input.name), is_error: false, notices: [] };
      } catch (error) {
        if (error instanceof GuideNotShipped) return { ...answer, text: error.message };
        throw error;
      }
    }
    const file = (await installed_files(root)).get(
      asset ? input.name : 'skills/' + input.name + '/SKILL.md',
    );
    return file
      ? { ...answer, text: await readFile(file, 'utf8'), is_error: false, notices: [] }
      : answer;
  }
  if (name !== 'list_skills' || answer.is_error || (input.section && input.section !== SECTION))
    return answer;
  const catalog = JSON.parse(answer.text);
  if (!Array.isArray(catalog.skills)) return answer;
  const shared = new Set(catalog.skills.map((skill: { name: string }) => skill.name));
  const files = await installed_files(root);
  const assets: string[] = [];
  for (const [path, file] of files) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(path);
    if (!match) {
      assets.push(path);
      continue;
    }
    const skill = match[1]!;
    if (shared.has(skill)) continue;
    const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(await readFile(file, 'utf8'));
    const { description, triggers } = header ? parse(header[1]!) : {};
    catalog.skills.push({ name: skill, description, triggers, section: SECTION });
  }
  catalog.count = catalog.skills.length;
  catalog.installed_files = assets;
  catalog.installed_file_help =
    'Read a supporting file with get_skill using its full skills/ or docs/ path as name. See docs/guides.txt for guide paths.';
  return { ...answer, text: JSON.stringify(catalog) };
}
