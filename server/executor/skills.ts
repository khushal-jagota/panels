import { BackendSpawnFailed } from '../conversation/backends/contracts.ts';
import { skill_description } from '../skills/logic.ts';
import { RETIRED_REGULAR_STAFF_SKILL_NAMES } from '../skills/native_publication.ts';
import { reserved_skill_name } from '../skills/personal_revision.ts';
import { relative_directory_components } from './machine/platform.ts';
import type { CanonicalSkillSnapshot, CanonicalSkillSource, SkillFile } from './wire.generated.ts';
function invalid(message: string): never {
  throw new Error(message);
}
export const ROLE_SKILL_NAMES = {
  ticket: 'panels-worker',
  chief: 'panels-chief-of-staff',
  manager: 'panels-manager',
  reviewer: null,
  subagent: null,
  conversation: null,
} as const;
export type SkillFolder = Map<string, SkillFolder | { bytes: Buffer; executable: boolean }>;
export function validate_skill_files(files: readonly SkillFile[]): SkillFolder {
  const root: SkillFolder = new Map();
  const paths = new Map<string, string>();
  for (const file of files) {
    let folder = root,
      path = '';
    const parts = relative_directory_components(file.path);
    if (parts.length > 33) invalid('skill file too deep');
    for (const [i, name] of parts.entries()) {
      if (Buffer.byteLength(name) > 255 || name.startsWith('.') || /[\p{Cc}\p{Cs}]/u.test(name))
        invalid('unsafe skill file name');
      path = path ? path + '/' + name : name;
      const folded = path.normalize().toLowerCase();
      const last = i === parts.length - 1;
      if (folded === 'skill.md' || (paths.has(folded) && (paths.get(folded) !== path || last)))
        invalid('duplicate skill file name');
      paths.set(folded, path);
      if (last) {
        const bytes = Buffer.from(file.content, 'base64');
        if (bytes.toString('base64') !== file.content) invalid('invalid skill file encoding');
        folder.set(name, { bytes, executable: file.executable });
      } else {
        const nested = folder.get(name) ?? new Map();
        if (!(nested instanceof Map)) invalid('skill file used as a folder');
        folder.set(name, nested);
        folder = nested;
      }
    }
  }
  return root;
}
export function validate_skill_source(source: CanonicalSkillSource): SkillFolder {
  const name = source.skill_name;
  if (name.length > 255 || !/^[A-Za-z0-9][A-Za-z0-9_-]*(?![\s\S])/u.test(name))
    invalid('unsafe skill name');
  if (source.personal && reserved_skill_name(name)) invalid('reserved skill name');
  if (/\p{Surrogate}/u.test(source.source_text)) {
    const points = [...source.source_text],
      index = points.findIndex((point) => /\p{Surrogate}/u.test(point));
    let end = index + 1;
    while (end < points.length && /\p{Surrogate}/u.test(points[end]!)) end++;
    const position =
      end === index + 1
        ? `character '\\u${points[index]!.charCodeAt(0).toString(16).padStart(4, '0')}' in position ${index}`
        : `characters in position ${index}-${end - 1}`;
    invalid(`'utf-8' codec can't encode ${position}: surrogates not allowed`);
  }
  skill_description(source.source_text, name);
  const folder = validate_skill_files(source.files ?? []);
  folder.set('SKILL.md', { bytes: Buffer.from(source.source_text), executable: false });
  return folder;
}
export function validate_skill_snapshot(
  snapshot: CanonicalSkillSnapshot,
  owner_kind?: keyof typeof ROLE_SKILL_NAMES,
): Map<string, SkillFolder> {
  try {
    const skills = new Map<string, SkillFolder>(),
      folded = new Set<string>();
    for (const source of snapshot.sources) {
      const name = source.skill_name;
      if (folded.has(name.toLowerCase())) invalid('duplicate skill name');
      folded.add(name.toLowerCase());
      const folder = validate_skill_source(source);
      skills.set(name, folder);
    }
    const required = snapshot.required_skill_names;
    if (new Set(required).size !== required.length) invalid('duplicate required skill name');
    // An agent with starting files needs no skill to know its job.
    if (required.length && !required.includes('panels'))
      invalid('the base Regular Staff skill is not required');
    const role = owner_kind === undefined ? null : ROLE_SKILL_NAMES[owner_kind];
    if (required.length && role !== null && !required.includes(role))
      invalid(`the ${role} skill is not required`);
    if (required.some((name) => RETIRED_REGULAR_STAFF_SKILL_NAMES.has(name)))
      invalid('required canonical skill is retired');
    if (required.some((name) => !skills.has(name))) invalid('required canonical skill is absent');
    return skills;
  } catch (error) {
    throw new BackendSpawnFailed(
      `invalid canonical skill snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
