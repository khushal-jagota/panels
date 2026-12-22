import type { SchemaStepBody } from './contracts.ts';

/** A Manager can have no project, and each Ticket stores its own. */
export const ticket_own_project_step: SchemaStepBody = {
  revision: 'ts_20270121_ticket_own_project',
  apply(tx) {
    // SQLite cannot drop NOT NULL, so the table is made again. Foreign keys are off here, so the
    // drop deletes no child row.
    tx.run(
      "CREATE TABLE managers_new (id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', project_id TEXT REFERENCES projects(id), manager_backend TEXT NOT NULL, manager_model TEXT NOT NULL, manager_reasoning_effort TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0,1)), recap TEXT NOT NULL DEFAULT '', launch_configuration_is_explicit INTEGER NOT NULL DEFAULT 0 CHECK(launch_configuration_is_explicit IN (0,1)), page TEXT CHECK(page IS NULL OR json_valid(page)), page_revision INTEGER NOT NULL DEFAULT 0, recap_updated_at INTEGER, sidebar_position INTEGER NOT NULL DEFAULT 0, recap_requested_at INTEGER, avatar_default_character TEXT, avatar_default_eyes TEXT, avatar_character TEXT, avatar_eyes TEXT, colour_default TEXT, colour TEXT, archived_at INTEGER CHECK(archived_at IS NULL OR settled=1))",
    );
    tx.run('INSERT INTO managers_new SELECT * FROM managers ORDER BY rowid');
    tx.run('DROP TABLE managers');
    tx.run('ALTER TABLE managers_new RENAME TO managers');
    tx.run('CREATE INDEX idx_managers_project_id ON managers(project_id)');
    const dirty = (row: 'OLD' | 'NEW') =>
      `INSERT INTO navigation_dirty(kind,id) SELECT 'managers',${row}.id WHERE NOT EXISTS(SELECT 1 FROM navigation_dirty WHERE kind='managers' AND id=${row}.id);`;
    tx.run(
      `CREATE TRIGGER navigation_managers_insert AFTER INSERT ON managers BEGIN ${dirty('NEW')} END`,
    );
    tx.run(
      `CREATE TRIGGER navigation_managers_update BEFORE UPDATE ON managers BEGIN ${dirty('OLD')}${dirty('NEW')} END`,
    );
    tx.run(
      `CREATE TRIGGER navigation_managers_delete BEFORE DELETE ON managers BEGIN ${dirty('OLD')} END`,
    );
    for (const [name, row] of [
      ['insert', 'NEW'],
      ['update', 'NEW'],
      ['delete', 'OLD'],
    ])
      tx.run(
        `CREATE TRIGGER "resource_workspace_manager_${name}" AFTER ${name!.toUpperCase()} ON "managers" WHEN 1 BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('workspace-manager',${row}.id,1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`,
      );
    tx.run(
      'UPDATE tickets SET project_id=(SELECT m.project_id FROM managers m WHERE m.id=tickets.manager_id) WHERE manager_id IS NOT NULL',
    );
  },
};
