import BetterSqlite3 from 'better-sqlite3';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expand_result } from '../../../conversation/record/data/tool_results.ts';
import { assert_test_database_path } from '../../test_paths.ts';
import { application_schema_seed } from '../admission.ts';
import { SEED_STATEMENT_QUERY } from '../index.ts';
import { SCHEMA_STEPS } from '../schema_steps/contracts.ts';
import {
  reverse_tool_results_step,
  tool_results_step,
} from '../schema_steps/ts_20270303_tool_results.ts';

interface Stored {
  conversation_id: string;
  sequence: number;
  payload: string;
  compressed: Buffer;
}

// The remaining rows are the resume point. Each commit leaves the current reader usable.
export function expand_tool_results(path: string) {
  const step = SCHEMA_STEPS.find((s) => s.revision === tool_results_step.revision)!;
  const previous = application_schema_seed.statements.filter(
    (s) => !/^CREATE TABLE (conversation_tool_results|tool_result_progress) /.test(s),
  );
  const db = new BetterSqlite3(assert_test_database_path(path), {
    fileMustExist: true,
    timeout: 0,
  });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE');
    const revision = db.prepare('SELECT version_num FROM alembic_version').pluck().all();
    const check = (expected: readonly string[]) => {
      const actual = db.prepare(SEED_STATEMENT_QUERY).pluck().all();
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error('Unexpected database schema');
    };
    if (revision.length === 1 && revision[0] === step.previous_revision) {
      check(previous);
      db.exec('COMMIT');
      return;
    }
    if (
      revision.length !== 1 ||
      revision[0] !== step.revision ||
      application_schema_seed.alembicRevision !== step.revision
    )
      throw new Error('Expected the release that added compressed results');
    check(application_schema_seed.statements);
    db.exec('COMMIT');
    const next = db.prepare(`SELECT r.conversation_id,r.sequence,r.compressed,e.payload
      FROM conversation_tool_results r LEFT JOIN conversation_events e USING(conversation_id,sequence) LIMIT 32`);
    const update = db
      .prepare(
        `UPDATE conversation_events SET payload=?
       WHERE conversation_id=? AND sequence=? AND kind='tool_call_finished' RETURNING payload`,
      )
      .pluck();
    const remove = db.prepare(
      'DELETE FROM conversation_tool_results WHERE conversation_id=? AND sequence=?',
    );
    const batch = db.transaction(() => {
      const rows = next.all() as Stored[];
      for (const row of rows) {
        const { detail, ...fields } = JSON.parse(row.payload);
        const original = expand_result(row.compressed, detail.zstd);
        const json = original.toString('utf8');
        const { detail: text, ...rest } = JSON.parse(json);
        if (
          typeof text !== 'string' ||
          JSON.stringify(rest) !== JSON.stringify(fields) ||
          !Buffer.from(json).equals(original) ||
          update.get(json, row.conversation_id, row.sequence) !== json
        )
          throw new Error('Could not verify the original tool result');
        remove.run(row.conversation_id, row.sequence);
      }
      return rows.length;
    });
    while (batch()) {}
    db.transaction(() => {
      if (
        db
          .prepare(
            `SELECT 1 FROM conversation_events WHERE kind='tool_call_finished'
        AND json_type(payload,'$.detail')='object' LIMIT 1`,
          )
          .get()
      )
        throw new Error('Unresolved tool result');
      if (db.pragma('integrity_check', { simple: true }) !== 'ok')
        throw new Error('Database integrity check failed');
      reverse_tool_results_step({ run: (sql) => db.prepare(sql).run() });
      db.prepare('UPDATE alembic_version SET version_num=?').run(step.previous_revision);
      check(previous);
    })();
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Expected the path to one stopped database');
  expand_tool_results(process.argv[2]);
}
