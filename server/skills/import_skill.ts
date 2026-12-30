import { skill_storage_message, string_too_long } from './size.ts';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadAccess, ReadSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import { github_files, type SkillGitHub, type GitHubArchive } from './github_import.ts';
import {
  archive_files,
  read_manifest,
  read_skill_folder,
  skill_folders,
  type ImportFile,
} from './import_files.ts';
import { render_new_skill } from './logic.ts';
import { check_personal_skill, prepare_skill, personal_skill_name } from './personal.ts';
import type { ImportChoice, SkillFile } from './personal_contracts.ts';
import { skill_revision } from './personal_revision.ts';

export function field(body: unknown, key: string) {
  const value = is_record(body) && body[key];
  if (typeof value !== 'string' || !value.trim())
    throw new PlannerError('validation', 'The skill needs a ' + key + '.');
  return value;
}

async function chosen_files(
  github: SkillGitHub | undefined,
  body: unknown,
  cleanup: AsyncDisposableStack,
  archive?: GitHubArchive,
): Promise<ImportFile[]> {
  const link = is_record(body) && body.link;
  try {
    if (typeof link === 'string') return await github_files(github, link, cleanup, archive);
    const filename = field(body, 'filename');
    if (filename.startsWith('.'))
      throw new PlannerError('validation', 'Hidden files stay out. Choose a visible skill file.');
    const bytes =
      is_record(body) && Buffer.isBuffer(body.upload)
        ? body.upload
        : Buffer.from(field(body, 'content'), 'base64');
    if (/\.md$/i.test(filename))
      return [{ path: 'SKILL.md', size: bytes.length, executable: false, read: async () => bytes }];
    if (/\.(zip|skill)$/i.test(filename)) return await archive_files(bytes);
    throw new PlannerError('validation', 'Choose a SKILL.md file, a .zip or a .skill.');
  } catch (error) {
    if (error instanceof PlannerError) throw error;
    throw new PlannerError(
      'validation',
      link
        ? 'Cannot open this GitHub link. Check the link and account access.'
        : 'Cannot open this skill archive. Check the file.',
    );
  }
}

export async function preview_import(
  database: ReadAccess,
  github: SkillGitHub | undefined,
  body: unknown,
  archive?: GitHubArchive,
) {
  const cleanup = new AsyncDisposableStack();
  try {
    const folders = skill_folders(await chosen_files(github, body, cleanup, archive));
    const result: ImportChoice<SkillFile>[] = [];
    for (const { manifest, files } of folders.values()) {
      let label = without_known_keys(manifest.path);
      try {
        const text = await read_manifest(manifest);
        label = personal_skill_name(text);
        const input = await read_skill_folder(files, text);
        // Short read: Check the name against standard skills after reading the files.
        const { name, description, revision } = database.read((sql) =>
          check_personal_skill(sql, '', input.text, input.attachments),
        );
        result.push({ ...input, name, description, revision });
      } catch (error) {
        const reason =
          error instanceof PlannerError
            ? error.message
            : string_too_long(error)
              ? skill_storage_message
              : 'This skill could not be read. Check the files and try again.';
        if (folders.size === 1) throw new PlannerError('validation', reason);
        result.push({ label, error: reason });
      }
    }
    return result;
  } finally {
    await cleanup.disposeAsync();
  }
}

export function prepare_skills(tx: ReadSql, body: unknown, choices?: ImportChoice<SkillFile>[]) {
  if (!is_record(body)) throw new PlannerError('validation', 'Choose a skill.');
  const source = { machine_id: '', computer: 'Written here' };
  if (body.source === 'write') {
    const text = render_new_skill(
      field(body, 'name'),
      field(body, 'description'),
      field(body, 'instructions'),
    );
    return [prepare_skill(tx, source, text, [], skill_revision(text, []), body.replace_revision)];
  }
  if (!Array.isArray(body.skills) || !body.skills.length)
    throw new PlannerError('validation', 'Choose a skill.');
  source.computer = body.source === 'github' ? 'GitHub' : 'File';
  const names = new Set<string>();
  return body.skills.map((skill: unknown) => {
    const choice =
      is_record(skill) && typeof skill.index === 'number' ? choices?.[skill.index] : undefined;
    if (!is_record(skill) || !choice || !('name' in choice) || choice.revision !== skill.revision)
      throw new PlannerError(
        'revision_conflict',
        'Open the skill again to review the files before saving.',
      );
    const prepared = prepare_skill(
      tx,
      source,
      choice.text,
      choice.attachments,
      choice.revision,
      skill.replace_revision,
    );
    if (names.has(prepared.saved.name))
      throw new PlannerError('validation', 'Choose one version of each skill.');
    names.add(prepared.saved.name);
    return prepared;
  });
}
