import { createHash } from 'node:crypto';
import { personal_source, skill_bytes } from '../../../skills/personal.ts';
import { skill_revision } from '../../../skills/personal_revision.ts';
import type { SchemaStepBody } from './contracts.ts';

export const skill_index_step: SchemaStepBody = {
  revision: 'ts_20270304_skill_index',
  apply(tx, data) {
    tx.run('ALTER TABLE ticket_worker_setups RENAME TO previous_worker_setups');
    tx.run(`CREATE TABLE ticket_worker_setups (
      ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL,machine_id TEXT NOT NULL,
      step TEXT NOT NULL CHECK(step IN ('preparing_workspace','waiting_for_skills','starting_worker')),
      began_at INTEGER NOT NULL)`);
    tx.run('INSERT INTO ticket_worker_setups SELECT * FROM previous_worker_setups');
    tx.run('DROP TABLE previous_worker_setups');
    tx.run(`CREATE TABLE personal_skill_index (
      name TEXT PRIMARY KEY COLLATE NOCASE REFERENCES personal_skills(name) ON DELETE CASCADE,
      revision TEXT NOT NULL, digest TEXT NOT NULL, paths TEXT NOT NULL, byte_count INTEGER NOT NULL,
      computer TEXT NOT NULL, source_machine TEXT NOT NULL, shared_folder TEXT)`);
    if (!data) throw new Error('Indexing existing skills requires stopped database access');
    data.text_function('personal_skill_metadata', (value) => {
      const row = JSON.parse(value);
      try {
        const source = personal_source(row);
        const paths = source.files!.map((file) => file.path);
        const bytes = skill_bytes(row.name, row.source_text, JSON.parse(row.files));
        return JSON.stringify({
          revision: skill_revision(row.source_text, paths),
          digest: createHash('sha256').update(bytes).digest('hex'),
          paths,
          bytes: bytes.length,
        });
      } catch {
        // Leave damaged rows removable without letting them block starts.
        return 'null';
      }
    });
    tx.run(`WITH indexed AS MATERIALIZED (
      SELECT name,computer,source_machine,shared_folder,personal_skill_metadata(
        json_object('name',name,'source_text',source_text,'files',files,'shared_folder',shared_folder)
      ) AS metadata FROM personal_skills
    ) INSERT INTO personal_skill_index
      SELECT name,json_extract(metadata,'$.revision'),json_extract(metadata,'$.digest'),
        json_extract(metadata,'$.paths'),json_extract(metadata,'$.bytes'),computer,source_machine,shared_folder
      FROM indexed WHERE metadata!='null'`);
  },
};
