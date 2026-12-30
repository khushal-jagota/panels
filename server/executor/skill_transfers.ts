import { createHash } from 'node:crypto';
import type { Database } from '../core/database/contracts.ts';
import { skill_bytes } from '../skills/personal.ts';

// Keep only the current transfer in memory. An unrelated save never loads any other files.
const active = new WeakMap<Database, { key: string; bytes: Buffer }>();
export function skill_set(database: Database, machine: string) {
  const entries = database.read((sql) =>
    sql.all<{ name: string; digest: string; shared_folder: string | null }>(
      `SELECT name,digest,CASE WHEN source_machine=? THEN shared_folder END AS shared_folder
    FROM personal_skill_index WHERE NOT EXISTS (SELECT 1 FROM managed_skills WHERE skill_name=name COLLATE NOCASE) ORDER BY name`,
      [machine],
    ),
  );
  const index = Buffer.from(
    JSON.stringify(
      entries.map(({ digest, shared_folder }) => ({
        digest,
        ...(shared_folder ? { shared_folder } : {}),
      })),
    ),
  );
  const version = createHash('sha256').update(index).digest('hex');
  const current = active.get(database);
  if (current && !entries.some((entry) => entry.digest === current.key)) active.delete(database);
  function read(key: string) {
    if (key === version) return index;
    const entry = entries.find((item) => item.digest === key);
    if (!entry) return;
    const previous = active.get(database);
    if (previous?.key === key) return previous.bytes;
    const row = database.read((sql) =>
      sql.get<{ source_text: string; files: string }>(
        'SELECT source_text,files FROM personal_skills WHERE name=?',
        [entry.name],
      ),
    );
    if (!row) return;
    const bytes = skill_bytes(entry.name, row.source_text, JSON.parse(row.files));
    active.set(database, { key, bytes });
    return bytes;
  }
  return { version, names: entries.map((entry) => entry.name), read };
}
