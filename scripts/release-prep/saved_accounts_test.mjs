// Run from the checkout root with the pre-migration source directory as argument.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { saved_accounts_step } from '../../server/core/database/schema_steps/ts_20270310_saved_accounts.ts';

const source = process.argv[2];
const schema = JSON.parse(
  readFileSync(join(source, 'server/core/database/application_schema.json')),
);
const folder = mkdtempSync(join(tmpdir(), 'saved-accounts-'));
const old = join(folder, 'before.db'),
  next = join(folder, 'after.db');

function edit(path, change) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=OFF');
    change(db);
  } finally {
    db.close();
  }
}

function check(code) {
  const run = spawnSync(
    process.execPath,
    ['scripts/release-prep/saved_accounts.mjs', source, old, '.', next],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, code, run.stderr);
  const rows = run.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  return Object.fromEntries(rows.map((row) => [row.group, row]));
}

try {
  edit(old, (db) => {
    for (const statement of schema.statements) db.exec(statement);
    db.exec(`
      INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
        VALUES ('pen','pen','First','person','owner',0,1),('ink','pen','Other','person','owner',1,2);
      INSERT INTO agent_sign_in_machines(machine_id) VALUES ('remote');
      INSERT INTO agents(agent_key,machine_id) VALUES ('manager_one','remote');
      INSERT INTO managers(id,title,manager_backend,manager_model,created_at,updated_at)
        VALUES ('one','Fruit','pen','a',1,1),('two','Bread','pen','a',1,1);
      INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model) VALUES (1,'pen','a');
      INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at)
        VALUES ('first','pen','place','read',1);
    `);
    const insert = db.prepare(`INSERT INTO tickets(id,title,employee_backend,employee_account_id,
      machine_id,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      VALUES (?, 'Note','pen',?,?,'done','none','{}',1,1,'{}')`);
    insert.run('local', null, 'desk');
    insert.run('remote', null, 'remote');
    insert.run('cloud', null, 'cloud');
    insert.run('explicit', 'pen', 'desk');
    insert.run('removed', 'missing', 'desk');
  });
  copyFileSync(old, next);
  edit(next, (db) => saved_accounts_step.apply({ run: (text) => db.exec(text) }));
  const good = check(0);
  assert.equal(good.workers.total, 5);
  assert.equal(good.workers.refused, 1);
  assert.equal(good.managers.implicit, 2);
  edit(next, (db) =>
    db.exec(`
    UPDATE tickets SET employee_account_id='pen' WHERE id='local';
    UPDATE tickets SET employee_account_id='ink' WHERE id='explicit';
    DELETE FROM managers WHERE id='one';
    UPDATE manager_launch_defaults SET employee_account_id=NULL;
    UPDATE conversations SET account_id='ink';
  `),
  );
  const bad = check(1);
  assert.equal(bad.workers.changed, 2);
  assert.equal(bad.managers.missing, 1);
  assert.equal(bad.defaults.blank, 1);
  assert.equal(bad.conversations.changed, 1);
  console.log('Saved account comparison passed, including a swap with unchanged totals.');
} finally {
  rmSync(folder, { recursive: true });
}
