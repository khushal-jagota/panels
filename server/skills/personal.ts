import { fits_storage, skill_storage_message, string_too_long } from './size.ts';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { fail_stale_save } from '../core/stale_save.ts';
import { decode_value } from '../executor/protocol_values.ts';
import { validate_skill_source } from '../executor/skills.ts';
import { frontmatter_bounds } from './frontmatter.ts';
import { parse_skill, render_skill_from_existing_frontmatter } from './logic.ts';
import { is_new_skill_name } from './new_name.ts';
import type {
  PersonalSkills,
  DiscoveredSkill,
  SavedSkill,
  SavedSkillSummary,
  SkillFile,
} from './personal_contracts.ts';
import { private_path } from './private_entry.ts';
import { reserved_skill_name, skill_revision } from './personal_revision.ts';

interface Copy {
  name: string;
  source_text: string;
  computer: string;
  files: string;
  shared_folder?: string | null;
}

// A saved copy can predate today's file and name rules. Validate one row at a time.
export function personal_source(row: Omit<Copy, 'computer'>) {
  const { name, source_text, shared_folder } = row;
  if (
    shared_folder != null &&
    (!shared_folder ||
      shared_folder.startsWith('.') ||
      /[\\/\p{Cc}\p{Cs}]/u.test(shared_folder) ||
      Buffer.byteLength(shared_folder) > 255)
  )
    throw new PlannerError('validation', 'Invalid shared skill folder.');
  const files: SkillFile[] = JSON.parse(row.files);
  const source = decode_value(
    {
      skill_name: name,
      source_text,
      personal: true,
      files: files.map(({ path, content, executable }) => ({ path, content, executable })),
      ...(shared_folder ? { shared_folder } : {}),
    },
    'CanonicalSkillSource',
  );
  validate_skill_source(source);
  return source;
}
function metadata(name: string, text: string, files: SkillFile[]) {
  const bytes = skill_bytes(name, text, files);
  const paths = files.map((file) => file.path);
  return {
    digest: createHash('sha256').update(bytes).digest('hex'),
    paths: JSON.stringify(paths),
    revision: skill_revision(text, paths),
    size: bytes.length,
  };
}
function index_skill(tx: TransactionSql, name: string, index: ReturnType<typeof metadata>) {
  tx.run(
    `INSERT OR REPLACE INTO personal_skill_index(name,revision,digest,paths,byte_count,computer,source_machine,shared_folder)
    SELECT name,?,?,?,?,computer,source_machine,shared_folder FROM personal_skills WHERE name=?`,
    [index.revision, index.digest, index.paths, index.size, name],
  );
}

export function skill_bytes(name: string, text: string, files: SkillFile[]) {
  try {
    return Buffer.from(
      JSON.stringify({ skill_name: name, source_text: text, personal: true, files }),
    );
  } catch (error) {
    if (string_too_long(error)) throw new PlannerError('validation', skill_storage_message);
    throw error;
  }
}
function view(row: Copy): SavedSkill {
  const { name, source_text: text, computer } = row;
  const source = personal_source(row);
  const { description, markdown_body: body } = parse_skill(text, name);
  const files = source.files!.map((file) => file.path);
  return { name, description, body, text, computer, files, revision: skill_revision(text, files) };
}
export function saved_skill(sql: ReadSql, name: string, revision: string): SavedSkill {
  const row = sql.get<{ source_text: string; computer: string; paths: string }>(
    `SELECT p.source_text,i.computer,i.paths FROM personal_skills p JOIN personal_skill_index i ON i.name=p.name WHERE p.name=? AND i.revision=?`,
    [name, revision],
  );
  if (!row) fail_stale_save('skill');
  const { description, markdown_body: body } = parse_skill(row.source_text, name);
  return {
    name,
    computer: row.computer,
    revision,
    text: row.source_text,
    body,
    description,
    files: JSON.parse(row.paths),
  };
}
function stored_view(row: Copy): SavedSkill {
  try {
    return view(row);
  } catch {
    // Keep a damaged copy removable without sending its contents to the browser.
    return {
      name: row.name,
      computer: row.computer,
      inactive: 'invalid',
      description: '',
      body: '',
      text: '',
      files: [],
      revision: skill_revision(row.source_text, [row.files]),
    };
  }
}
export function personal_skills(
  sql: ReadSql,
  machines: { machine_id: string; computer: string; skills?: DiscoveredSkill[] }[],
): PersonalSkills {
  const reserved = new Set(
    sql
      .all<{ name: string }>('SELECT lower(skill_name) AS name FROM managed_skills')
      .map((row) => row.name),
  );
  const response: PersonalSkills = {
    mine: sql
      .all<{ name: string; computer: string; paths: string | null; revision: string }>(
        `SELECT p.name,i.computer,i.paths,i.revision FROM personal_skills p INDEXED BY sqlite_autoindex_personal_skills_1 LEFT JOIN personal_skill_index i ON i.name=p.name ORDER BY p.rowid DESC`,
      )
      .map(({ name, computer, paths, revision }) => {
        const saved: SavedSkillSummary =
          paths === null
            ? stored_view(sql.get<Copy>('SELECT * FROM personal_skills WHERE name=?', [name])!)
            : { name, computer, files: JSON.parse(paths), revision };
        if (!saved.inactive && reserved.has(name.toLowerCase())) saved.inactive = 'standard';
        return saved;
      }),
    found: [],
    away: [],
  };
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
  if (!row || stored_view(row).revision !== revision) fail_stale_save('skill');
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
export function personal_skill_name(text: string): string {
  require_clean(text);
  const [lines] = frontmatter_bounds(text);
  const name = parseDocument(lines.join(''), { version: '1.1' }).get('name');
  if (typeof name !== 'string' || !is_new_skill_name(name))
    throw new PlannerError(
      'validation',
      'Use a skill name with lowercase letters, numbers, hyphens or underscores.',
    );
  require_clean(name);
  return name;
}
function check_name(sql: ReadSql, name: string) {
  if (
    reserved_skill_name(name) ||
    sql.get('SELECT 1 FROM managed_skills WHERE skill_name=? COLLATE NOCASE', [name])
  )
    throw new PlannerError(
      'validation',
      'That name belongs to Regular Staff. Choose another skill name.',
    );
}
export function check_personal_skill(
  sql: ReadSql,
  computer: string,
  text: string,
  files: SkillFile[],
  shared_folder?: string,
) {
  const name = personal_skill_name(text);
  check_name(sql, name);
  for (const file of files) {
    if (private_path(file.path))
      throw new PlannerError('validation', 'This skill includes a hidden file or a synced folder.');
    require_clean(file.path);
    require_clean(Buffer.from(file.content, 'base64').toString('utf8'));
  }
  try {
    const encoded = JSON.stringify(files);
    const header = JSON.stringify({
      skill_name: name,
      source_text: text,
      personal: true,
      files: [],
    });
    if (!fits_storage(header.length + encoded.length - 2))
      throw new PlannerError('validation', skill_storage_message);
    const row = { name, source_text: text, files: encoded, computer };
    const saved = view({ ...row, shared_folder });
    require_clean(saved.description);
    return saved;
  } catch (error) {
    if (string_too_long(error)) throw new PlannerError('validation', skill_storage_message);
    if (error instanceof PlannerError) throw error;
    throw new PlannerError('validation', 'This skill has an invalid file name or file.');
  }
}
export function prepare_skill(
  tx: ReadSql,
  source: { computer: string; machine_id: string; shared_folder?: string },
  text: string,
  files: SkillFile[],
  revision: string,
  replace_revision: unknown,
) {
  const { computer, machine_id, shared_folder } = source;

  if (
    skill_revision(
      text,
      files.map((file) => file.path),
    ) !== revision
  )
    fail_stale_save('skill');
  const saved = check_personal_skill(tx, computer, text, files, shared_folder);
  const { name } = saved;
  return {
    saved,
    replace_revision,
    machine_id,
    shared_folder,
    encoded: Buffer.from(JSON.stringify(files)),
    index: metadata(name, text, files),
  };
}
export function save_skill(tx: TransactionSql, prepared: ReturnType<typeof prepare_skill>) {
  const { saved, replace_revision, machine_id, shared_folder, encoded, index } = prepared;
  const { name, text, computer } = saved;
  check_name(tx, name);
  if (replace_revision !== undefined) current(tx, name, replace_revision);
  else if (tx.get('SELECT 1 FROM personal_skills WHERE name=?', [name])) fail_stale_save('skill');
  tx.run(
    'INSERT OR REPLACE INTO personal_skills(name,source_text,files,computer,source_machine,shared_folder) VALUES(?,?,CAST(? AS TEXT),?,?,?)',
    [name, text, encoded, computer, machine_id, shared_folder ?? null],
  );
  index_skill(tx, name, index);
  return saved;
}
export function copy_skill(
  tx: TransactionSql,
  source: Parameters<typeof prepare_skill>[1],
  text: string,
  files: SkillFile[],
  revision: string,
  replace_revision: unknown,
) {
  return save_skill(tx, prepare_skill(tx, source, text, files, revision, replace_revision));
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
  if (tx.get('SELECT 1 FROM managed_skills WHERE skill_name=? COLLATE NOCASE', [name]))
    saved.inactive = 'standard';
  tx.run('UPDATE personal_skills SET source_text=? WHERE name=?', [text, name]);
  index_skill(tx, name, metadata(name, text, JSON.parse(row.files)));
  return saved;
}
export function remove_personal_skill(tx: TransactionSql, name: string, revision: unknown) {
  current(tx, name, revision);
  tx.run('DELETE FROM personal_skills WHERE name=?', [name]);
  return { ok: true };
}
