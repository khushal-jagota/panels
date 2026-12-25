/** GitHub becomes one connection of the home. The sign-ins on the machines stop counting. */
import type { SchemaStepBody } from './contracts.ts';

export const github_connection_step: SchemaStepBody = {
  revision: 'ts_20270214_github_connection',
  apply(tx) {
    // The relay adds the login itself, so the home keeps its own sealed copy.
    tx.run('ALTER TABLE connection_accounts ADD COLUMN sealed_login TEXT');
    // One Project can have repositories of two accounts.
    tx.run(
      'ALTER TABLE project_repositories ADD COLUMN github_account_id TEXT REFERENCES connection_accounts(account_id) ON DELETE SET NULL',
    );
    // `owner/name` in lower case. GitHub refused each of them to a home without a login, so its work
    // waits while its account is signed out.
    tx.run('CREATE TABLE private_github_repositories (repository TEXT PRIMARY KEY)');
    // A home that has code on GitHub shows the sign-in as stopped, so the person connects it once.
    tx.run(
      `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,stopped_at,created_at,updated_at)
      SELECT lower(hex(randomblob(16))),'github','GitHub','github','short_code','none','signed_out',unixepoch(),unixepoch(),unixepoch()
      WHERE NOT EXISTS (SELECT 1 FROM connection_accounts WHERE service='github')
        AND EXISTS (SELECT 1 FROM project_repositories WHERE lower(repository_url) LIKE 'https://github.com/%'
          OR lower(repository_url) LIKE 'https://%@github.com/%'
          OR lower(repository_url) LIKE 'git@github.com:%' OR lower(repository_url) LIKE 'ssh://git@github.com/%')`,
    );
  },
};
