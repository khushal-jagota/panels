/** GitHub becomes one connection of the home. The sign-ins on the machines stop counting. */
import type { SchemaStepBody } from './contracts.ts';

/**
 * A copy of the rule at this step, because a step must not change with the code. An address with a
 * login stays, because nobody chose to throw that login away.
 */
const GITHUB =
  /^(?:https?:\/\/(?:www\.)?github\.com(?::\d+)?\/|ssh:\/\/(?:[^/@:]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^/@:]+@)?(?:ssh\.)?github\.com:\/?)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;
const https_address = (address: string): string => {
  const repository = GITHUB.exec(address.trim())?.[1];
  return repository === undefined || address.startsWith('https://github.com/')
    ? address
    : `https://github.com/${repository}.git`;
};

export const github_connection_step: SchemaStepBody = {
  revision: 'ts_20270214_github_connection',
  apply(tx, data) {
    // The relay adds the login itself, so the home keeps its own sealed copy.
    tx.run('ALTER TABLE connection_accounts ADD COLUMN sealed_login TEXT');
    // One Project can have repositories of two accounts.
    tx.run(
      'ALTER TABLE project_repositories ADD COLUMN github_account_id TEXT REFERENCES connection_accounts(account_id) ON DELETE SET NULL',
    );
    // Only an HTTPS address goes through the connection. SSH uses a key of the machine.
    data!.text_function('github_https_address', https_address);
    tx.run('UPDATE project_repositories SET repository_url=github_https_address(repository_url)');
    // `owner/name` in lower case. GitHub refused each of them to a home without a login, so its work
    // waits while its account is signed out.
    tx.run('CREATE TABLE private_github_repositories (repository TEXT PRIMARY KEY)');
    // A home that has code on GitHub shows the sign-in as stopped, so the person connects it once.
    tx.run(
      `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,stopped_at,created_at,updated_at)
      SELECT lower(hex(randomblob(16))),'github','GitHub','github','short_code','none','signed_out',unixepoch(),unixepoch(),unixepoch()
      WHERE NOT EXISTS (SELECT 1 FROM connection_accounts WHERE service='github')
        AND EXISTS (SELECT 1 FROM project_repositories WHERE repository_url LIKE 'https://github.com/%'
          OR repository_url LIKE '%://%@github.com/%')`,
    );
  },
};
