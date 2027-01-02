// Compare private, sanitized databases immediately before and after the upgrade.
// Use each release's own start decision. Never emit account names or record IDs.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [oldSource, oldCopy, newSource, newCopy] = process.argv.slice(2);
if (!newCopy || resolve(oldCopy) === resolve(newCopy)) {
  throw new Error('Expected OLD_SOURCE OLD_DATABASE NEW_SOURCE NEW_DATABASE');
}

const groups = {
  workers:
    'SELECT id, employee_backend program, employee_account_id account_id, machine_id FROM tickets',
  managers: `SELECT m.id, m.manager_backend program, m.manager_account_id account_id, a.machine_id
    FROM managers m LEFT JOIN agents a ON a.agent_key='manager_'||m.id`,
  defaults:
    'SELECT singleton id, employee_backend program, employee_account_id account_id, NULL machine_id FROM manager_launch_defaults',
  conversations:
    'SELECT conversation_id id, backend_key program, account_id, machine_id FROM conversations',
};

async function snapshot(source, path, before) {
  const { account_for_start } = await import(
    pathToFileURL(resolve(source, 'server/agent_accounts/index.ts'))
  );
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const statements = new Map();
    function query(text) {
      if (!statements.has(text)) statements.set(text, db.prepare(text));
      return statements.get(text);
    }
    const sql = {
      get: (text, args = []) => query(text).get(...args),
      all: (text, args = []) => query(text).all(...args),
    };
    const records = {};
    for (const [group, statement] of Object.entries(groups)) {
      const rows = new Map();
      for (const { id, program, account_id, machine_id } of sql.all(statement)) {
        // Old conversation rows without an account used the program's first login.
        const saved = before && group === 'conversations' ? (account_id ?? program) : account_id;
        const start = account_for_start(sql, {
          program,
          account_id: saved,
          runs_on: machine_id ?? undefined,
        });
        if (rows.has(id)) throw new Error('Duplicate record in ' + group);
        rows.set(id, {
          program,
          machine_id,
          implicit: account_id === null,
          account: before ? (start.account_id ?? saved) : saved,
          refused: 'refusal' in start,
        });
      }
      records[group] = rows;
    }
    return records;
  } finally {
    db.close();
  }
}

const before = await snapshot(oldSource, oldCopy, true);
const after = await snapshot(newSource, newCopy, false);
for (const group of Object.keys(groups)) {
  const old = before[group],
    current = after[group];
  const counts = {
    total: old.size,
    implicit: 0,
    refused: 0,
    missing: 0,
    added: 0,
    changed: 0,
    blank: 0,
  };
  for (const [id, row] of old) {
    const next = current.get(id);
    if (row.implicit) counts.implicit++;
    if (row.refused) counts.refused++;
    if (!next) counts.missing++;
    else if (!next.account) counts.blank++;
    else if (['program', 'machine_id', 'account', 'refused'].some((key) => row[key] !== next[key]))
      counts.changed++;
  }
  for (const id of current.keys()) if (!old.has(id)) counts.added++;
  console.log(JSON.stringify({ group, ...counts }));
  if (counts.missing || counts.added || counts.changed || counts.blank) process.exitCode = 1;
}
