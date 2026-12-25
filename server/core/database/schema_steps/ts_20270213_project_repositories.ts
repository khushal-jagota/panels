/** A Project can have more than one repository, so each repository is a row of its own. */
import type { SchemaStepBody } from './contracts.ts';

export const project_repositories_step: SchemaStepBody = {
  revision: 'ts_20270213_project_repositories',
  apply(tx) {
    tx.run(
      "CREATE TABLE project_repositories (id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,name TEXT NOT NULL COLLATE NOCASE,repository_url TEXT NOT NULL,default_branch TEXT,ticket_use TEXT NOT NULL CHECK(ticket_use IN ('main','every_ticket','when_needed')),created_at INTEGER NOT NULL,UNIQUE(project_id,name))",
    );
    tx.run(
      "CREATE UNIQUE INDEX project_main_repository ON project_repositories(project_id) WHERE ticket_use='main'",
    );
    // A Ticket keeps its checkouts when its Project changes, so it has its own copy of each address.
    tx.run(
      'CREATE TABLE ticket_repositories (ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,name TEXT NOT NULL COLLATE NOCASE,repository_url TEXT NOT NULL,default_branch TEXT,published_branch TEXT,published_revision TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(ticket_id,name))',
    );
    tx.run(
      'CREATE TABLE ticket_code (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,code_json TEXT NOT NULL CHECK(json_valid(code_json)))',
    );
    // The name is the last part of the address. The names that a Ticket folder uses itself stay free.
    tx.run(`INSERT INTO project_repositories(id,project_id,name,repository_url,default_branch,ticket_use,created_at)
      WITH trimmed AS (SELECT *,rtrim(repository_url,'/') AS address FROM projects WHERE repository_url IS NOT NULL),
      paths AS (SELECT *,replace(iif(lower(substr(address,-4))='.git',substr(address,1,length(address)-4),address),':','/') AS path FROM trimmed),
      names AS (SELECT *,substr(path,length(rtrim(path,replace(path,'/','')))+1) AS last FROM paths)
      SELECT id || '_main',id,
        CASE WHEN last='' OR last GLOB '[.-]*' OR last GLOB '*[^A-Za-z0-9._-]*' THEN 'repository'
          WHEN lower(last) IN ('worktree','artifacts','build-cache','logs') THEN last || '-2'
          ELSE last END,
        repository_url,default_branch,'main',created_at FROM names ORDER BY id`);
    tx.run('ALTER TABLE projects DROP COLUMN repository_url');
    tx.run('ALTER TABLE projects DROP COLUMN default_branch');
  },
};
