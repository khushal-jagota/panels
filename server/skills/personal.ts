import { parseDocument } from 'yaml';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { fail_stale_save } from '../core/stale_save.ts';
import { validate_skill_files } from '../executor/skills.ts';
import { frontmatter_bounds } from './frontmatter.ts';
import { parse_skill, render_skill_from_existing_frontmatter } from './logic.ts';
import { is_new_skill_name } from './new_name.ts';
import type {
  PersonalSkills,
  DiscoveredSkill,
  SavedSkill,
  SkillFile,
} from './personal_contracts.ts';
import { reserved_skill_name, skill_revision } from './personal_revision.ts';

interface Copy {
  name: string;
  source_text: string;
  computer: string;
  files: string;
}

function view(row: Copy): SavedSkill {
  const { name, source_text: text, computer } = row;
  const { description, markdown_body: body } = parse_skill(text, name);
  const files = (JSON.parse(row.files) as SkillFile[]).map((file) => file.path);
  return { name, description, body, text, computer, files, revision: skill_revision(text, files) };
}
export function personal_skills(
  sql: ReadSql,
  machines: { machine_id: string; computer: string; skills?: DiscoveredSkill[] }[],
): PersonalSkills {
  const response: PersonalSkills = {
    mine: sql.all<Copy>('SELECT * FROM personal_skills ORDER BY rowid DESC').map(view),
    found: [],
    away: [],
  };
  const reserved = new Set(
    sql
      .all<{ name: string }>('SELECT lower(skill_name) AS name FROM managed_skills')
      .map((row) => row.name),
  );
  for (const { computer, machine_id, skills } of machines) {
    if (!skills) {
      response.away.push(computer);
      continue;
    }
    for (const skill of skills)
      if (!reserved.has(skill.name.toLowerCase()))
        response.found.push({ ...skill, machine_id, computer });
  }
  return response;
}
function current(sql: ReadSql, name: string, revision: unknown): Copy {
  const row = sql.get<Copy>('SELECT * FROM personal_skills WHERE name=?', [name]);
  if (!row || view(row).revision !== revision) fail_stale_save('skill');
  return row;
}
function require_clean(text: string) {
  if (without_known_keys(text) !== text)
    throw new PlannerError(
      'validation',
      'This skill contains a key. Remove the key before copying or saving.',
    );
  if (/\p{Surrogate}/u.test(text))
    throw new PlannerError('validation', 'This text is not valid Unicode.');
}
export function copy_skill(
  tx: TransactionSql,
  source: { computer: string; machine_id: string; shared_folder?: string },
  text: string,
  files: SkillFile[],
  revision: string,
  replace_revision: unknown,
): SavedSkill {
  const { computer, machine_id, shared_folder } = source;
  if (
    shared_folder !== undefined &&
    (!shared_folder || shared_folder.startsWith('.') || /[\\/\p{Cc}]/u.test(shared_folder))
  )
    throw new PlannerError('validation', 'Invalid shared skill folder.');
  require_clean(text);
  if (
    skill_revision(
      text,
      files.map((file) => file.path),
    ) !== revision
  )
    fail_stale_save('skill');
  const [lines] = frontmatter_bounds(text);
  const name = parseDocument(lines.join(''), { version: '1.1' }).get('name');
  if (
    typeof name !== 'string' ||
    !is_new_skill_name(name) ||
    reserved_skill_name(name) ||
    tx.get('SELECT 1 FROM managed_skills WHERE skill_name=? COLLATE NOCASE', [name])
  )
    throw new PlannerError(
      'validation',
      'That name belongs to Regular Staff. Change the name on the computer first.',
    );
  if (replace_revision !== undefined) current(tx, name, replace_revision);
  else if (tx.get('SELECT 1 FROM personal_skills WHERE name=?', [name])) fail_stale_save('skill');
  try {
    validate_skill_files(files);
  } catch {
    throw new PlannerError('validation', 'This skill has an invalid file name or file.');
  }
  for (const file of files) {
    require_clean(file.path);
    require_clean(Buffer.from(file.content, 'base64').toString('utf8'));
  }
  const row = { name, source_text: text, files: JSON.stringify(files), computer };
  const saved = view(row);
  tx.run(
    'INSERT OR REPLACE INTO personal_skills(name,source_text,files,computer,source_machine,shared_folder) VALUES(?,?,?,?,?,?)',
    [name, text, row.files, computer, machine_id, shared_folder ?? null],
  );
  return saved;
}
export function edit_personal_skill(
  tx: TransactionSql,
  name: string,
  revision: unknown,
  description: string,
  body: string,
): SavedSkill {
  const row = current(tx, name, revision);
  require_clean(description);
  require_clean(body);
  const text = render_skill_from_existing_frontmatter(row.source_text, {
    expected_skill_name: row.name,
    description,
    markdown_body: body,
  });
  require_clean(text);
  const saved = view({ ...row, source_text: text });
  tx.run('UPDATE personal_skills SET source_text=? WHERE name=?', [text, name]);
  return saved;
}
export function remove_personal_skill(tx: TransactionSql, name: string, revision: unknown) {
  current(tx, name, revision);
  tx.run('DELETE FROM personal_skills WHERE name=?', [name]);
  return { ok: true };
}
