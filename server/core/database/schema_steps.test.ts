import { claim_run } from '../../measure_sources/run_actions.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, it } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import {
  applySchemaSteps,
  createDatabase,
  createDatabaseFromSeed,
  createReadAccess,
  SEED_STATEMENT_QUERY,
} from './index.ts';
import { application_schema_seed } from './admission.ts';
import { OWNER } from '../contracts.ts';
import { SCHEMA_STEPS, link_schema_steps } from './schema_steps/contracts.ts';
import { machine_names_step } from './schema_steps/ts_0025_machine_names.ts';
import { worker_type_names_step } from './schema_steps/ts_20270204_worker_type_names.ts';
import { render_worker_guide, render_workflow_guide } from '../../worker_types/guidance.ts';
import { read_definition, workflow_from_preset } from '../../worker_types/store.ts';
import { save_worker_type_definition } from '../../worker_settings/service.ts';
import { read_skill } from '../../skills/service.ts';
import { write_skill_home } from '../../skills/sources.ts';
import { stale_references } from '../../skills/staleness.ts';
import {
  LIVE_NAVIGATION_VIEW_ORDERED_TABLE,
  LIVE_SIGNAL_SOURCE_AGENTS_TRIGGERS,
  live_baseline_variant,
} from './schema_steps/live_baseline_variant.ts';
import { build_schema_artifacts } from './tools/generate_seed.ts';
import type { ApplicationSchemaSeed } from './contracts.ts';
import {
  BASELINE_SEED,
  TEST_SCHEMA_STEPS,
  dangling_fk_step,
  failing_step,
  probe_step,
  rebuild_step,
} from './schema_steps/testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function baseline_database(seed: ApplicationSchemaSeed = BASELINE_SEED): string {
  const root = mkdtempSync(join(tmpdir(), 'panels-schema-steps-'));
  roots.push(root);
  const path = join(root, 'planner.db');
  createDatabaseFromSeed(path, seed, () => {}).close();
  return path;
}
function state(path: string) {
  const reader = createReadAccess(path);
  try {
    return reader.read((sql) => ({
      revision: sql
        .all<{ version_num: string }>('SELECT version_num FROM alembic_version')
        .map((row) => row.version_num),
      statements: sql.all<{ sql: string }>(SEED_STATEMENT_QUERY).map((row) => row.sql),
    }));
  } finally {
    reader.close();
  }
}

it('a failing step rolls back only itself and a second try completes; a drifted baseline runs no step', () => {
  // Partial DDL must never commit.
  for (const broken of [failing_step, dangling_fk_step]) {
    const path = baseline_database();
    assert.throws(
      () =>
        applySchemaSteps(path, [probe_step, broken], {
          head_revision: broken.revision,
          expected_statements: null,
          refuse_pending: false,
          baseline: BASELINE_SEED,
        }),
      broken === failing_step ? /scripted schema step failure/ : /foreign key violation/,
    );
    const after = state(path);
    assert.deepEqual(after.revision, [probe_step.revision]);
    assert(after.statements.some((sql) => sql.startsWith('CREATE TABLE schema_step_probe ')));
    assert(
      !after.statements.some((sql) => /schema_step_(failed|orphan)/.test(sql)),
      'the broken step left its DDL',
    );
  }
  const root = mkdtempSync(join(tmpdir(), 'panels-schema-steps-'));
  roots.push(root);
  const drifted = join(root, 'drifted.db');
  const [first, ...rest] = BASELINE_SEED.statements;
  createDatabaseFromSeed(
    drifted,
    { ...BASELINE_SEED, statements: [first!.replace('(', '(  '), ...rest] },
    () => {},
  ).close();
  const before = state(drifted);
  assert.throws(
    () =>
      applySchemaSteps(drifted, TEST_SCHEMA_STEPS, {
        head_revision: rebuild_step.revision,
        expected_statements: null,
        refuse_pending: false,
        baseline: BASELINE_SEED,
      }),
    /schema text differs from the baseline, so no step ran/,
  );
  assert.deepEqual(state(drifted), before);

  // A second try after a failure in the middle runs only the steps that are left.
  {
    const path = join(mkdtempSync(join(tmpdir(), 'panels-schema-steps-')), 'planner.db');
    roots.push(resolve(path, '..'));
    const setup = new BetterSqlite3(path);
    setup.exec(`
    CREATE TABLE alembic_version (version_num TEXT NOT NULL PRIMARY KEY);
    INSERT INTO alembic_version VALUES ('start');
    CREATE TABLE parent (parent_id TEXT PRIMARY KEY);
    CREATE TABLE child (parent_id TEXT REFERENCES parent(parent_id));
    INSERT INTO parent VALUES ('p'),('q'); INSERT INTO child VALUES ('p');`);
    setup.close();
    const apply = (deleted: string) =>
      applySchemaSteps(
        path,
        [
          {
            revision: 'column',
            previous_revision: 'start',
            apply: (tx) => tx.run('ALTER TABLE parent ADD COLUMN note TEXT'),
          },
          {
            revision: 'delete',
            previous_revision: 'column',
            apply(tx) {
              tx.run("UPDATE parent SET note='seen'");
              tx.run(`DELETE FROM parent WHERE parent_id='${deleted}'`);
            },
          },
        ],
        {
          head_revision: 'delete',
          expected_statements: null,
          refuse_pending: false,
          baseline: null,
        },
      );
    const rows = () => {
      const reader = new BetterSqlite3(path, { readonly: true });
      try {
        return [
          reader.prepare('SELECT version_num FROM alembic_version').pluck().get(),
          reader.prepare('SELECT * FROM parent ORDER BY parent_id').raw().all(),
        ];
      } finally {
        reader.close();
      }
    };
    assert.throws(() => apply('p'), /delete left 1 foreign key violation/);
    assert.deepEqual(rows(), [
      'column',
      [
        ['p', null],
        ['q', null],
      ],
    ]);
    assert.deepEqual(apply('q').applied, ['delete']);
    assert.deepEqual(rows(), ['delete', [['p', 'seen']]]);
  }
});

it('the step checks cover the tables a step touched, and the tables that point to them only when a parent key can change', () => {
  const steps = {
    trigger_write: "INSERT INTO trigger_source VALUES ('a')",
    new_index: 'CREATE INDEX damaged_y ON damaged(y)',
    parent_delete: 'DELETE FROM parent',
    parent_drop: 'DROP TABLE parent',
    unrelated_table: 'CREATE TABLE unrelated (unrelated_id TEXT PRIMARY KEY)',
  };
  for (const [name, statement] of Object.entries(steps)) {
    const root = mkdtempSync(join(tmpdir(), 'panels-schema-steps-'));
    roots.push(root);
    const path = join(root, 'planner.db');
    const setup = new BetterSqlite3(path);
    // Real homes use incremental auto_vacuum, which moves root pages on CREATE and DROP.
    setup.pragma('auto_vacuum = INCREMENTAL');
    setup.exec(`
      CREATE TABLE alembic_version (version_num TEXT NOT NULL PRIMARY KEY);
      INSERT INTO alembic_version VALUES ('start');
      CREATE TABLE damaged (id INTEGER PRIMARY KEY, x TEXT, y TEXT);
      CREATE INDEX damaged_x ON damaged(x);
      INSERT INTO damaged (x, y) VALUES ('x1', 'y1'), ('x2', 'y2');
      CREATE TABLE trigger_source (value TEXT);
      CREATE TRIGGER trigger_source_copy AFTER INSERT ON trigger_source
        BEGIN INSERT INTO damaged (x, y) VALUES (NEW.value, NEW.value); END;
      CREATE TABLE parent (parent_id TEXT PRIMARY KEY);
      CREATE TABLE child (parent_id TEXT REFERENCES parent(parent_id));
      INSERT INTO parent VALUES ('p'); INSERT INTO child VALUES ('p');`);
    setup.unsafeMode(true);
    setup.pragma('writable_schema = ON');
    setup
      .prepare(
        "UPDATE sqlite_schema SET sql = 'CREATE INDEX damaged_x ON damaged(y)' WHERE name = 'damaged_x'",
      )
      .run();
    setup.close();
    const step = {
      revision: name,
      previous_revision: 'start',
      apply: (tx: { run(sql: string): void }) => tx.run(statement),
    };
    const run = () =>
      applySchemaSteps(path, [step], {
        head_revision: name,
        expected_statements: null,
        refuse_pending: false,
        baseline: null,
      });
    if (name === 'unrelated_table') assert.deepEqual(run().applied, [name]);
    else
      assert.throws(
        run,
        name.startsWith('parent_')
          ? /left 1 foreign key violation/
          : /integrity check failed after schema step/,
        name,
      );
  }

  // The tables that point to a changed one are read only when a parent key can change.
  {
    const root = mkdtempSync(join(tmpdir(), 'panels-schema-steps-'));
    roots.push(root);
    const run = (name: string, statements: string[]) => {
      const path = join(root, `${name}.db`);
      const setup = new BetterSqlite3(path);
      setup.pragma('auto_vacuum = INCREMENTAL');
      setup.pragma('foreign_keys = OFF');
      // The orphan of `witness` was there before the step, so an error proves that the step read it.
      setup.exec(`
      CREATE TABLE alembic_version (version_num TEXT NOT NULL PRIMARY KEY);
      INSERT INTO alembic_version VALUES ('start');
      CREATE TABLE parent (parent_id TEXT PRIMARY KEY, label TEXT, code TEXT UNIQUE);
      CREATE TABLE witness (parent_id TEXT REFERENCES parent(parent_id));
      CREATE TABLE numbered (id INTEGER PRIMARY KEY, label TEXT);
      CREATE TABLE numbered_witness (id INTEGER REFERENCES numbered(id));
      CREATE TABLE source (parent_id TEXT);
      CREATE TABLE spare (id TEXT);
      CREATE TABLE "É" (id TEXT PRIMARY KEY);
      CREATE TABLE "é" (id TEXT PRIMARY KEY);
      CREATE TABLE accent_witness (id TEXT REFERENCES "É"(id));
      CREATE TABLE last_witness (id TEXT REFERENCES last(id));
      CREATE TABLE last (id TEXT PRIMARY KEY);
      INSERT INTO "É" VALUES ('p'); INSERT INTO accent_witness VALUES ('orphan');
      INSERT INTO last_witness VALUES ('orphan');
      INSERT INTO parent VALUES ('p','a','1'),('q','b','2');
      INSERT INTO witness VALUES ('p'),('orphan');
      INSERT INTO numbered VALUES (1,'a');
      INSERT INTO numbered_witness VALUES (1),(9);`);
      setup.close();
      applySchemaSteps(
        path,
        [
          {
            revision: 'end',
            previous_revision: 'start',
            apply(tx) {
              for (const statement of statements) tx.run(statement);
            },
          },
        ],
        { head_revision: 'end', expected_statements: null, refuse_pending: false, baseline: null },
      );
    };
    const skipped = {
      add_column: ['ALTER TABLE parent ADD COLUMN note TEXT', 'UPDATE parent SET note=label'],
      add_index: ['CREATE INDEX parent_label ON parent(label)'],
    };
    for (const [name, statements] of Object.entries(skipped)) run(name, statements);
    const checked = {
      delete_parent: ["DELETE FROM parent WHERE parent_id='q'"],
      delete_by_trigger: [
        `CREATE TRIGGER source_delete AFTER INSERT ON source
        BEGIN DELETE FROM parent WHERE parent_id = NEW.parent_id; END`,
        "INSERT INTO source VALUES ('q')",
      ],
      change_key: ["UPDATE parent SET parent_id='r' WHERE parent_id='q'"],
      replace_row: ["UPDATE OR REPLACE parent SET code='1' WHERE parent_id='q'"],
      row_number_key: ["UPDATE numbered SET label='c'"],
      rebuild: [
        'CREATE TABLE parent_new (parent_id TEXT PRIMARY KEY, label TEXT, code TEXT UNIQUE)',
        'INSERT INTO parent_new SELECT * FROM parent',
        'DROP TABLE parent',
        'ALTER TABLE parent_new RENAME TO parent',
      ],
      // The new table takes the pages and the text of the old one.
      same_table_again: ['DROP TABLE last', 'CREATE TABLE last (id TEXT PRIMARY KEY)'],
      // SQLite folds only ASCII letters, so these are two tables.
      accent_name: ['DELETE FROM "É"'],
      // The plan does not show what a virtual table writes.
      virtual_table: [
        'CREATE VIRTUAL TABLE notes USING fts5(body)',
        'ALTER TABLE parent ADD COLUMN note TEXT',
        "INSERT INTO notes VALUES ('a')",
      ],
      // A drop can move other tables to new pages, so a page no longer names one table.
      drop_elsewhere: ['DROP TABLE spare', 'ALTER TABLE parent ADD COLUMN note TEXT'],
    };
    for (const [name, statements] of Object.entries(checked))
      assert.throws(() => run(name, statements), /foreign key violation/, name);
  }
});

it('migrated database equals the generated seed; a one-character difference refuses and rolls back the last step', async () => {
  // Fresh and migrated databases must not drift apart.
  const repository = resolve(import.meta.dirname, '../../..');
  const seed = JSON.parse(
    (await build_schema_artifacts(repository, TEST_SCHEMA_STEPS)).seed,
  ) as ApplicationSchemaSeed;
  assert.equal(seed.alembicRevision, rebuild_step.revision);

  const migrated = baseline_database();
  assert.deepEqual(
    applySchemaSteps(migrated, TEST_SCHEMA_STEPS, {
      head_revision: rebuild_step.revision,
      expected_statements: seed.statements,
      refuse_pending: false,
      baseline: BASELINE_SEED,
    }),
    {
      from_revision: BASELINE_SEED.alembicRevision,
      to_revision: rebuild_step.revision,
      applied: [probe_step.revision, rebuild_step.revision],
    },
  );
  assert.deepEqual(state(migrated), {
    revision: [rebuild_step.revision],
    statements: seed.statements,
  });
  const reader = createReadAccess(migrated);
  try {
    assert.deepEqual(
      reader.read((sql) => sql.all('SELECT probe_id, kind FROM schema_step_probe')),
      [{ probe_id: 'probe', kind: 'a' }],
    );
  } finally {
    reader.close();
  }

  const statements = [...seed.statements];
  const last = statements.length - 1;
  statements[last] = statements[last]! + ' ';
  const refused = baseline_database();
  assert.throws(
    () =>
      applySchemaSteps(refused, TEST_SCHEMA_STEPS, {
        head_revision: rebuild_step.revision,
        expected_statements: statements,
        refuse_pending: false,
        baseline: BASELINE_SEED,
      }),
    /differs from this release's seed/,
  );
  const after = state(refused);
  assert.deepEqual(after.revision, [probe_step.revision]);
  assert(after.statements.some((sql) => sql.includes("CHECK (kind IN ('a', 'b'))")));
});

const HEAD_REVISION = SCHEMA_STEPS.at(-1)!.revision;

// Live databases store these names, so they must never change. New steps go after them.
const FROZEN_STEP_NAMES = [
  'ts_0001_open_backend_keys',
  'ts_0002_project_repository',
  'ts_0003_ticket_worker_setups',
  'ts_0004_drop_ideas',
  'ts_0005_client_versions',
  'ts_0006_server_link',
  'ts_0007_machine_backend_state',
  'ts_0008_conversation_machine',
  'ts_0009_work_moves',
  'ts_0010_answer_receipt_index',
  'ts_0011_remove_tickets_blocks',
  'ts_0012_empty_attachments',
  'ts_0013_owner_send_receipts',
  'ts_0014_work_move_operations',
  'ts_0015_owner_time_zone',
  'ts_0016_agent_message_acceptances',
  'ts_0017_recipient_deliveries',
  'ts_0018_backup_failed_preference',
  'ts_0019_live_activities',
  'ts_0020_credential_fields',
  'ts_0021_fast_start',
  'ts_0022_cheap_readiness_scan',
  'ts_0023_worker_step_owner',
  'ts_0024_backend_card_reads',
  'ts_0025_machine_names',
  'ts_0026_ticket_saved_choice',
  'ts_0027_dataset_reports_every',
  'ts_20261202_ticket_starting_branch',
  'ts_20261202_agent_reset_ownership',
];

const release_steps = (path: string) =>
  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: application_schema_seed.alembicRevision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
it('a database at the last numbered step upgrades through a date-named step', () => {
  // A new step has no number or written predecessor, so a database at the last numbered step must
  // find it by the chain's added link.
  const numbered = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === 'ts_0027_dataset_reports_every') + 1,
  );
  const last_numbered = numbered.at(-1)!.revision;
  const path = baseline_database();
  applySchemaSteps(path, numbered, {
    head_revision: last_numbered,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  write(path, [
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('project', 'Project', 0, 0)",
  ]);
  const dated = {
    revision: 'ts_20261202_probe_column',
    apply: (tx: { run(sql: string): void }) =>
      tx.run('ALTER TABLE projects ADD COLUMN probe_note TEXT'),
  };
  const chain = link_schema_steps(numbered[0]!, [...numbered.slice(1), dated]);
  assert.deepEqual(
    applySchemaSteps(path, chain, {
      head_revision: dated.revision,
      expected_statements: null,
      refuse_pending: false,
      baseline: null,
    }),
    { from_revision: last_numbered, to_revision: dated.revision, applied: [dated.revision] },
  );
  const reader = createReadAccess(path);
  try {
    assert.deepEqual(
      reader.read((sql) => sql.all("SELECT id, probe_note FROM projects WHERE id = 'project'")),
      [{ id: 'project', probe_note: null }],
    );
  } finally {
    reader.close();
  }
  assert.deepEqual(state(path).revision, [dated.revision]);
});

it('release upgrades preserve source ownership, Manager order, recipient fences and activity reconciliation', () => {
  const recovery_index = SCHEMA_STEPS.findIndex(
    (step) => step.revision === 'ts_20261202_agent_reset_ownership',
  );
  const prior = SCHEMA_STEPS.slice(0, recovery_index);
  const path = baseline_database();
  applySchemaSteps(path, prior, {
    head_revision: 'ts_20261202_ticket_starting_branch',
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  write(path, [
    "INSERT INTO recipient_lifecycles VALUES ('manager','existing',7,1),('ticket','interrupted-renewal',2,1),('ticket','later-restart',3,1)",
    `INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,generation,payload,state,attempt_id)
      VALUES ('first','ticket','interrupted-renewal','fresh','{"lifecycle_generation":2,"retired_conversation_id":"old"}','{}','awaiting_lifecycle','first'),
             ('second','ticket','later-restart','fresh','{"lifecycle_generation":2,"retired_conversation_id":"old"}','{}','refused','second')`,
    "INSERT INTO projects(id,name,created_at,updated_at) VALUES('p','Project',0,0)",
    "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES('z','Old','p','codex','model',1,5),('b','Tie B','p','codex','model',2,6),('a','Tie A','p','codex','model',2,7)",
    "INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsible_manager_id,responsibility_revision,source_revision,created_at,updated_at) VALUES('owned','Owned','p','account','manager','z',3,5,0,0)",
    "INSERT INTO measure_source_runs(id,source_id,mode,trigger,status,source_revision,script_revision,script_sha256,frozen_at,required_outputs,created_at) VALUES('legacy','owned','collection','manual','pending',5,1,'hash',0,'[]',0)",
    "INSERT INTO notification_apns_devices(device_id,owner_id,device_token,bundle_id,environment,registration_version,created_at,updated_at) VALUES ('phone','owner','ab','com.example.panels','production',1,0,0)",
    "INSERT INTO notification_live_activities(device_id,push_to_start_token,update_token,started_at,last_cards_json,updated_at) VALUES ('phone','cc','dd',1,'[]',1)",
  ]);
  assert.deepEqual(
    release_steps(path).applied,
    SCHEMA_STEPS.slice(recovery_index).map((step) => step.revision),
  );
  const db = createDatabase(path);
  try {
    assert.deepEqual(
      db.read((sql) =>
        sql.get(
          "SELECT responsible_kind,legacy_id AS responsible_manager_id,responsible_ticket_id,responsibility_revision,s.source_revision,requested_by FROM measure_sources s JOIN manager_id_replacements ON manager_id=responsible_manager_id JOIN measure_source_runs r ON r.source_id=s.id WHERE r.id='legacy'",
        ),
      ),
      {
        responsible_kind: 'manager',
        responsible_manager_id: 'z',
        responsible_ticket_id: null,
        responsibility_revision: 3,
        source_revision: 5,
        requested_by: null,
      },
    );
    assert.equal(
      db.write((tx) => claim_run(tx, 'legacy', { now: 10 })),
      null,
    );
    assert.deepEqual(
      db.read((sql) => sql.get("SELECT status FROM measure_source_runs WHERE id='legacy'")),
      { status: 'interrupted' },
    );
  } finally {
    db.close();
  }

  const reader = createReadAccess(path);
  try {
    assert.deepEqual(
      reader.read((sql) =>
        sql.get(
          'SELECT generation,retiring FROM recipient_lifecycles WHERE recipient_kind=? AND recipient_id=?',
          ['manager', 'existing'],
        ),
      ),
      { generation: 7, retiring: 1 },
    );
    assert.deepEqual(
      reader.read((sql) =>
        sql.all(
          "SELECT recipient_id,retiring FROM recipient_lifecycles WHERE recipient_kind='ticket' ORDER BY recipient_id",
        ),
      ),
      [
        { recipient_id: 'interrupted-renewal', retiring: 0 },
        { recipient_id: 'later-restart', retiring: 1 },
      ],
    );
    assert.deepEqual(
      reader.read((sql) =>
        sql.all(`SELECT legacy_id AS id,sidebar_position,updated_at
          FROM managers JOIN manager_id_replacements ON manager_id=managers.id ORDER BY sidebar_position`),
      ),
      [
        { id: 'z', sidebar_position: 0, updated_at: 5 },
        { id: 'a', sidebar_position: 1, updated_at: 7 },
        { id: 'b', sidebar_position: 2, updated_at: 6 },
      ],
    );
    assert.deepEqual(
      reader.read((sql) => sql.all('SELECT * FROM agent_reset_ownership')),
      [],
    );
    assert.deepEqual(
      reader.read((sql) => sql.all('SELECT * FROM executor_synthetic_receipts')),
      [],
    );
    assert.deepEqual(
      reader.read((sql) =>
        sql.get(
          'SELECT generation,phase,report_registration_version,pending_attempt_id,update_token FROM notification_live_activities WHERE device_id=?',
          ['phone'],
        ),
      ),
      {
        generation: 0,
        phase: 'unknown',
        report_registration_version: 0,
        pending_attempt_id: null,
        update_token: 'dd',
      },
    );
  } finally {
    reader.close();
  }
});

const write = (path: string, statements: readonly string[]) => {
  const database = createDatabase(path);
  try {
    database.write((tx) => {
      for (const statement of statements) tx.run(statement);
    });
  } finally {
    database.close();
  }
};
const keyed_rows = (kind: string) => [
  `INSERT INTO backend_model_enablement (backend_key, model_id, enabled) VALUES ('${kind}', 'model', 1)`,
  `INSERT INTO backend_usage_snapshots (backend_key, observed_at) VALUES ('${kind}', 1)`,
  `INSERT INTO native_usage_files (provider, source_key, file_key, snapshot) VALUES ('${kind}', 'source', 'file', '{}')`,
  `INSERT INTO native_usage_sources (provider, source_key, snapshot) VALUES ('${kind}', 'source', '{}')`,
];
const REBUILT_AND_REFERENCING = [
  'notification_preferences',
  'backend_model_enablement',
  'backend_usage_snapshots',
  'backend_usage_windows',
  'measure_sources',
  'native_usage_files',
  'native_usage_sources',
];
function rows(path: string) {
  const reader = createReadAccess(path);
  try {
    return reader.read((sql) =>
      REBUILT_AND_REFERENCING.map((table) => sql.all(`SELECT * FROM ${table} ORDER BY 1, 2`)),
    );
  } finally {
    reader.close();
  }
}
function foreign_key_violations(path: string): unknown[] {
  const connection = new BetterSqlite3(path, { readonly: true, fileMustExist: true });
  try {
    return connection.prepare('PRAGMA foreign_key_check').all();
  } finally {
    connection.close();
  }
}
const RUNTIME_NAVIGATION_VIEW_ORDERED = LIVE_NAVIGATION_VIEW_ORDERED_TABLE.replace(
  'CREATE TABLE ',
  'CREATE TABLE IF NOT EXISTS ',
);
const ORDERED_ROW =
  "INSERT INTO navigation_view_ordered VALUES ('section', 'profile', 'en', 0, 'ticket', 't1', 1, x'01', x'02')";
function ordered_rows(path: string) {
  const reader = createReadAccess(path);
  try {
    return reader.read((sql) => sql.all('SELECT * FROM navigation_view_ordered'));
  } finally {
    reader.close();
  }
}
const digest = (path: string) =>
  [path, path + '-wal'].map((file) =>
    createHash('sha256')
      .update(existsSync(file) ? readFileSync(file) : '')
      .digest('hex'),
  );

it('the frozen step names keep their order at the start of the chain', () => {
  assert.deepEqual(
    SCHEMA_STEPS.slice(0, FROZEN_STEP_NAMES.length).map((step) => step.revision),
    FROZEN_STEP_NAMES,
  );
});

it('step 1 gives every accepted baseline the same schema and preserves navigation rows', () => {
  const live_variant = live_baseline_variant(BASELINE_SEED.statements);
  assert(live_variant !== null);
  const first_step = SCHEMA_STEPS[0]!;
  let normal_schema: string[] | undefined;
  for (const [statements, navigation_table] of [
    [BASELINE_SEED.statements, false],
    [BASELINE_SEED.statements, true],
    [live_variant, false],
    [live_variant, true],
  ] as const) {
    const path = baseline_database({ ...BASELINE_SEED, statements });
    if (navigation_table) write(path, [RUNTIME_NAVIGATION_VIEW_ORDERED, ORDERED_ROW]);
    const ordered_before = navigation_table ? ordered_rows(path) : [];
    assert.deepEqual(
      applySchemaSteps(path, [first_step], {
        head_revision: first_step.revision,
        expected_statements: null,
        refuse_pending: false,
        baseline: BASELINE_SEED,
      }),
      {
        from_revision: BASELINE_SEED.alembicRevision,
        to_revision: first_step.revision,
        applied: [first_step.revision],
      },
    );
    const schema = state(path).statements;
    normal_schema ??= schema;
    assert.deepEqual(schema, normal_schema);
    assert.deepEqual(ordered_rows(path), ordered_before);
  }
});

it('the release chain brings a used database to the exact seed and preserves its rows', () => {
  const statements = live_baseline_variant(BASELINE_SEED.statements);
  assert(statements !== null);
  const path = baseline_database({ ...BASELINE_SEED, statements });
  write(path, [RUNTIME_NAVIGATION_VIEW_ORDERED, ORDERED_ROW]);
  write(path, [
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('project', 'Project', 0, 0)",
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('project_panels', 'Panels', 0, 0), ('project_wren', 'Wren', 0, 0), ('project_rewire', 'Rewire', 0, 0), ('project_vylo', 'Vylo', 0, 0), ('project_personal', 'Personal', 0, 0)",
    ...keyed_rows('codex'),
    "INSERT INTO goals (id, project_id, title, why, kind, active, completed, page, revision, created_at, updated_at, employee_backend, employee_launch_model) VALUES ('goal_codex', 'project', 'Goal', 'Why', 'binary', 1, 0, '{}', 1, 0, 0, 'codex', 'model')",
    "INSERT INTO backend_usage_windows (backend_key, window_kind, model_id, used_percent, resets_at) VALUES ('codex', 'five_hour', '', 40, 2)",
    "INSERT INTO measure_sources (id, name, project_id, account, responsible_kind, responsible_goal_id, responsibility_revision, source_revision, created_at, updated_at) VALUES ('source', 'Source', 'project', 'account', 'goal', 'goal_codex', 1, 1, 0, 0)",
    "INSERT INTO notification_preferences VALUES ('panels', 'stall_alarm', 0, 5)",
  ]);
  for (const statement of keyed_rows('acme'))
    assert.throws(() => write(path, [statement]), /CHECK constraint failed/);
  const before = rows(path);
  assert(before.every((table) => table.length === 1));
  const ordered_before = ordered_rows(path);
  assert.equal(ordered_before.length, 1);

  assert.deepEqual(release_steps(path), {
    from_revision: BASELINE_SEED.alembicRevision,
    to_revision: HEAD_REVISION,
    applied: SCHEMA_STEPS.map((step) => step.revision),
  });
  assert.deepEqual(state(path), {
    revision: [HEAD_REVISION],
    statements: application_schema_seed.statements,
  });
  const project_reader = createReadAccess(path);
  try {
    assert.deepEqual(
      project_reader.read((sql) =>
        sql.all(
          "SELECT p.id, r.repository_url, r.default_branch FROM projects p LEFT JOIN project_repositories r ON r.project_id=p.id WHERE p.id IN ('project_panels', 'project_wren', 'project_rewire', 'project_vylo', 'project_personal') ORDER BY p.id",
        ),
      ),
      [
        {
          id: 'project_panels',
          repository_url: 'https://github.com/khushal-jagota/panels.git',
          default_branch: 'staging',
        },
        { id: 'project_personal', repository_url: null, default_branch: null },
        {
          id: 'project_rewire',
          repository_url: 'https://github.com/khushal-jagota/rewire.git',
          default_branch: 'main',
        },
        {
          id: 'project_vylo',
          repository_url: 'https://github.com/khushal-jagota/vylo-convex.git',
          default_branch: 'main',
        },
        {
          id: 'project_wren',
          repository_url: 'https://github.com/khushal-jagota/Wren.git',
          default_branch: 'main',
        },
      ],
    );
  } finally {
    project_reader.close();
  }
  const [measure_sources_before] = before.splice(
    REBUILT_AND_REFERENCING.indexOf('measure_sources'),
    1,
  );
  const after = rows(path);
  const [measure_sources_after] = after.splice(
    REBUILT_AND_REFERENCING.indexOf('measure_sources'),
    1,
  );
  assert.deepEqual(after, before);
  const { responsible_goal_id, ...kept } = measure_sources_before![0] as Record<string, unknown>;
  assert.equal(responsible_goal_id, 'goal_codex');
  assert.deepEqual(measure_sources_after, [
    {
      ...kept,
      responsible_kind: 'chief',
      responsible_ticket_id: null,
      responsibility_revision: 2,
      paused_by_user: 0,
      schedule_from: null,
    },
  ]);
  assert.deepEqual(ordered_rows(path), ordered_before);
  assert.deepEqual(foreign_key_violations(path), []);
  write(path, keyed_rows('acme'));
  write(path, ["INSERT INTO notification_preferences VALUES ('panels', 'backup_failed', 1, 6)"]);
});

it('the answer receipt step indexes the receipt lookup', () => {
  const path = baseline_database();
  release_steps(path);
  const connection = new BetterSqlite3(path, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(
      connection
        .prepare("SELECT tbl_name FROM sqlite_master WHERE type='index' AND name=?")
        .all('idx_conversation_events_answer_operation_id'),
      [{ tbl_name: 'conversation_events' }],
    );
    const plan = connection
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM conversation_events ' +
          "WHERE conversation_id=? AND json_extract(payload,'$.operation_id')=? " +
          "AND kind IN ('permission_answered','user_input_answered') ORDER BY sequence DESC LIMIT 1",
      )
      .all('conversation', 'operation') as { detail: string }[];
    assert(
      plan.some((row) =>
        row.detail.includes('USING INDEX idx_conversation_events_answer_operation_id'),
      ),
      JSON.stringify(plan),
    );
  } finally {
    connection.close();
  }
});

it('step 1 refuses before writing on any baseline difference but the recorded live ones', () => {
  // Accepting the live baseline variant must not widen into accepting drift.
  const live_variant = live_baseline_variant(BASELINE_SEED.statements)!;
  const [insert_trigger] = Object.values(LIVE_SIGNAL_SOURCE_AGENTS_TRIGGERS);
  const partial = BASELINE_SEED.statements.map((statement) =>
    statement.startsWith('CREATE TRIGGER signal_source_agents_insert ')
      ? insert_trigger!
      : statement,
  );
  const [first, ...rest] = live_variant;
  for (const statements of [
    partial,
    [first!.replace('(', '(  '), ...rest],
    [...live_variant, LIVE_NAVIGATION_VIEW_ORDERED_TABLE.replace(',UNIQUE', ', UNIQUE')],
  ]) {
    const path = baseline_database({ ...BASELINE_SEED, statements });
    const before = digest(path);
    assert.throws(
      () => release_steps(path),
      /schema text differs from the baseline, so no step ran/,
    );
    assert.deepEqual(digest(path), before);
  }
});

// The attachment table rebuild must preserve accepted and uncertain upload identities, which a
// fresh seed cannot prove.
it('the empty-attachment step preserves every upload field and only relaxes the byte minimum', () => {
  const path = baseline_database();
  const old_steps = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === 'ts_0012_empty_attachments'),
  );
  applySchemaSteps(path, old_steps, {
    head_revision: old_steps.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const original = new BetterSqlite3(path);
  for (const [index, upload_state] of ['ready', 'admitted', 'linked'].entries()) {
    original
      .prepare('INSERT INTO conversation_video_uploads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        'upload_' + index,
        JSON.stringify({
          kind: 'ticket',
          id: 'ticket',
          expected_conversation_id: 'conversation',
          message_scope:
            index === 0
              ? JSON.stringify(['manager', 'manager_id', 'sender', 'message'])
              : undefined,
        }),
        'proof_' + index + '.bin',
        17,
        17,
        upload_state,
        'application/octet-stream',
        123456,
        'recorded note',
        'sender_' + index,
        index === 0 ? null : 'conversation',
        'f_' + index,
        index === 2 ? 'accepted' : null,
      );
  }
  const expected = original
    .prepare('SELECT * FROM conversation_video_uploads ORDER BY upload_id')
    .all();
  original.close();
  release_steps(path);
  const upgraded = new BetterSqlite3(path);
  try {
    assert.deepEqual(
      upgraded.prepare('SELECT * FROM conversation_video_uploads ORDER BY upload_id').all(),
      expected.map((row, index) => ({
        ...(row as object),
        uploader:
          index === 0 ? '{"kind":"manager","id":"manager_id"}' : '{"kind":"owner","id":"owner"}',
      })),
    );
    const insert = upgraded.prepare(
      "INSERT INTO conversation_video_uploads(upload_id,destination_json,filename,byte_count,state,expires_at,stored_file_id) VALUES (?,'{}','empty.bin',?,'reserved',999,'f_empty')",
    );
    insert.run('zero', 0);
    assert.equal(
      (
        upgraded
          .prepare("SELECT byte_count FROM conversation_video_uploads WHERE upload_id='zero'")
          .get() as { byte_count: number }
      ).byte_count,
      0,
    );
    assert.throws(() => insert.run('negative', -1), /CHECK constraint failed/);
  } finally {
    upgraded.close();
  }
});

it('removes nested Tickets blocks without changing other document data or exact integers', () => {
  const path = baseline_database();
  const old_steps = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === 'ts_0011_remove_tickets_blocks'),
  );
  applySchemaSteps(path, old_steps, {
    head_revision: old_steps.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const db = new BetterSqlite3(path);
  const original =
    '{"blocks":[{"type":"tickets","id":"first"},{"type":"section","id":"s","blocks":[{"type":"tickets","id":"nested"},{"type":"text","id":"t","text":"keep"}],"views":[{"id":"v","label":"V","blocks":[{"type":"tickets","id":"view"}]}]},{"type":"tickets","id":"last"}],"number":9007199254740993}';
  const expected =
    '{"blocks":[{"type":"section","id":"s","blocks":[{"type":"text","id":"t","text":"keep"}],"views":[{"id":"v","label":"V","blocks":[]}]}],"number":9007199254740993}';
  try {
    db.prepare(
      "INSERT INTO projects (id,name,created_at,updated_at) VALUES ('project','Project',0,0)",
    ).run();
    db.prepare(
      "INSERT INTO managers (id,title,project_id,manager_backend,manager_model,created_at,updated_at,page,page_revision) VALUES ('m','Manager','project','codex','model',0,0,?,3)",
    ).run(original);
    db.prepare('INSERT INTO chief_page (singleton,page,page_revision) VALUES (1,?,4)').run(
      original,
    );
    db.prepare(
      "INSERT INTO goals (id,project_id,title,why,kind,active,completed,page,revision,created_at,updated_at,employee_backend,employee_launch_model) VALUES ('g','project','Goal','Why','binary',1,0,?,5,0,0,'codex','model')",
    ).run(original);
  } finally {
    db.close();
  }
  const through_tickets_blocks = SCHEMA_STEPS.slice(0, old_steps.length + 1);
  applySchemaSteps(path, through_tickets_blocks, {
    head_revision: through_tickets_blocks.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const read = new BetterSqlite3(path, { readonly: true });
  try {
    assert.deepEqual(read.prepare('SELECT page,page_revision FROM managers').get(), {
      page: expected,
      page_revision: 4,
    });
    assert.deepEqual(read.prepare('SELECT page,page_revision FROM chief_page').get(), {
      page: expected,
      page_revision: 5,
    });
    assert.deepEqual(read.prepare('SELECT page,revision FROM goals').get(), {
      page: expected,
      revision: 6,
    });
  } finally {
    read.close();
  }
});

it('the machine names and worker type name steps rewrite only old defaults and keep every row', () => {
  // The step's SQL names old values, so a step that matches no rows still succeeds, and the chain
  // test holds no such rows.
  const connection = new BetterSqlite3(':memory:');
  try {
    connection.exec(`
      CREATE TABLE mac_executor_presence (machine_id TEXT PRIMARY KEY);
      CREATE TABLE mac_inbox_positions (sender_id TEXT, conversation_id TEXT);
      CREATE TABLE mac_runs (conversation_id TEXT PRIMARY KEY, executor_incarnation TEXT,
        stop_state TEXT, machine_id TEXT);
      CREATE INDEX mac_runs_machine ON mac_runs(machine_id,conversation_id);
      CREATE INDEX mac_runs_machine_stopping ON mac_runs(machine_id,executor_incarnation,conversation_id) WHERE stop_state='stopping';
      CREATE INDEX mac_runs_machine_unresolved ON mac_runs(machine_id,conversation_id) WHERE stop_state<>'closed';
      CREATE TABLE tickets (id TEXT PRIMARY KEY, locale TEXT, machine_id TEXT);
      CREATE TRIGGER tickets_legacy_machine AFTER INSERT ON tickets WHEN NEW.locale='macos' BEGIN SELECT 1; END;
      CREATE TABLE stall_findings (finding_key TEXT PRIMARY KEY, kind TEXT NOT NULL);
      INSERT INTO mac_executor_presence VALUES ('m');
      INSERT INTO mac_inbox_positions VALUES ('s','c');
      INSERT INTO mac_runs VALUES ('c','i','open','m');
      INSERT INTO tickets VALUES ('away','macos','m'),('home','vps','h');
      INSERT INTO stall_findings VALUES ('mac_turn_silent:c:3','mac_turn_silent'),
        ('mac_lease_failing:mac','mac_lease_failing'),
        ('mac_lease_failing:machine=m:mac','mac_lease_failing'),
        ('vps_save_failed:c','vps_save_failed');
    `);
    machine_names_step.apply({ run: (sql) => connection.exec(sql) });
    const all = (sql: string) => connection.prepare(sql).all();
    assert.deepEqual(all('SELECT * FROM machine_presence'), [{ machine_id: 'm' }]);
    assert.equal(all('SELECT * FROM machine_inbox_positions').length, 1);
    assert.equal(all('SELECT * FROM machine_runs').length, 1);
    assert.deepEqual(all('SELECT id,locale FROM tickets ORDER BY id'), [
      { id: 'away', locale: 'external' },
      { id: 'home', locale: 'vps' },
    ]);
    assert.deepEqual(all('SELECT kind,finding_key FROM stall_findings ORDER BY finding_key'), [
      { kind: 'machine_lease_failing', finding_key: 'machine_lease_failing:machine' },
      { kind: 'machine_lease_failing', finding_key: 'machine_lease_failing:machine=m:machine' },
      { kind: 'machine_turn_silent', finding_key: 'machine_turn_silent:c:3' },
      { kind: 'vps_save_failed', finding_key: 'vps_save_failed:c' },
    ]);
    assert.deepEqual(
      all(
        "SELECT name FROM sqlite_master WHERE name GLOB 'mac_*' OR name='tickets_legacy_machine'",
      ),
      [],
    );
  } finally {
    connection.close();
  }

  // Prove all six worker_type_names_step cases: both old names, edited names, edited skills,
  // installed Coding package, empty home without types, and existing Tickets keeping old stages.
  const run_names_step = (db: BetterSqlite3.Database) =>
    worker_type_names_step.apply(
      { run: (sql) => db.exec(sql) },
      {
        all: <Row>(sql: string) => db.prepare(sql).all() as Row[],
        text_function: (name, fn) => db.function(name, { deterministic: true }, fn),
      },
    );
  const setup_tables = (db: BetterSqlite3.Database) =>
    db.exec(`
      CREATE TABLE worker_types (worker_type TEXT PRIMARY KEY, position INTEGER NOT NULL, definition_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE managed_skills (skill_name TEXT PRIMARY KEY, source_text TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE tickets (id TEXT PRIMARY KEY, workflow_json TEXT NOT NULL);
    `);
  const mk_type = (
    worker_type: string,
    label: string,
    stage_label: string,
    skill: string,
    guidance = '',
  ) =>
    JSON.stringify({
      worker_type,
      label,
      guidance,
      stages: [
        {
          id: 'needs_brief',
          label: 'Brief',
          gating_field: 'brief',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: '',
        },
        {
          id: 'needs_proposed_tickets',
          label: stage_label,
          gating_field: 'proposed_tickets',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: `A good ${stage_label} field.`,
        },
        {
          id: 'done',
          label: 'Done',
          gating_field: null,
          is_terminal: true,
          ownership_mode: null,
          instructions: '',
        },
      ],
      fields: [
        { id: 'brief', label: 'Brief' },
        { id: 'proposed_tickets', label: stage_label },
      ],
      profile: {
        specialist_skill: skill,
        default_backend: 'codex',
        default_model: '',
        default_reasoning_effort: null,
        toolset_profile: 'default',
      },
    });

  // Case 1: home without types succeeds cleanly.
  const empty = new BetterSqlite3(':memory:');
  try {
    setup_tables(empty);
    run_names_step(empty);
    assert.deepEqual(empty.prepare('SELECT * FROM worker_types').all(), []);
  } finally {
    empty.close();
  }

  // Case 2: home with both old names, edited skills, installed Coding package, edited stage name,
  // and an existing Ticket keeping its old stages.
  const home = new BetterSqlite3(':memory:');
  try {
    setup_tables(home);
    const old_ticket_workflow = JSON.stringify({
      label: 'Initiative Planning',
      stages: [{ id: 'needs_proposed_tickets', label: 'Proposed Tickets' }],
      fields: [{ id: 'proposed_tickets', label: 'Proposed Tickets' }],
    });
    home.prepare('INSERT INTO tickets VALUES (?, ?)').run('t_old', old_ticket_workflow);
    const ins_type = home.prepare('INSERT INTO worker_types VALUES (?, ?, ?, 0)');
    ins_type.run(
      'new_worker',
      0,
      mk_type('new_worker', 'New Worker', 'Drafting', 'panels-worker-new-worker'),
    );
    ins_type.run(
      'initiative_planning',
      1,
      mk_type(
        'initiative_planning',
        'Initiative Planning',
        'Proposed Tickets',
        'panels-worker-initiative-planning',
        'Sequence: Proposed Tickets.',
      ),
    );
    ins_type.run(
      'planner',
      2,
      mk_type(
        'planner',
        'Planner',
        'Proposed Tickets',
        'panels-worker-planner',
        'Coding package planner.',
      ),
    );
    const edited_stage_default_field = JSON.parse(
      mk_type(
        'custom_plan',
        'Custom Plan',
        'Planned Work',
        'panels-worker-custom-plan',
        'Do not touch Proposed Tickets here.',
      ),
    );
    edited_stage_default_field.fields[1].label = 'Proposed Tickets';
    ins_type.run('custom_plan', 3, JSON.stringify(edited_stage_default_field));
    ins_type.run('null_def', 4, 'null');
    const ins_skill = home.prepare('INSERT INTO managed_skills VALUES (?, ?, 0)');
    ins_skill.run(
      'panels-worker-new-worker',
      '---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker\nStage: `needs_brief`. Owner: worker (display name Staff owned). Result: `brief`.\nCustom User prose stays.\n',
    );
    ins_skill.run(
      'panels-worker-initiative-planning',
      '---\nname: panels-worker-initiative-planning\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Staff owned). Result: `brief`.\nCustom User prose stays.\nProposed Tickets -> Done.\n',
    );
    ins_skill.run(
      'panels-worker-planner',
      '---\nname: panels-worker-planner\ndescription: d\n---\n\n# Planner\n## Proposed Tickets\nStage: `needs_proposed_tickets`. Owner: worker (display name Staff owned). Result: `proposed_tickets`.\nPackage instructions.\n',
    );
    ins_skill.run(
      'panels-worker-custom-plan',
      '---\nname: panels-worker-custom-plan\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Staff owned). Result: `brief`.\nKeep Proposed Tickets and plain Staff owned prose untouched.\n',
    );

    run_names_step(home);

    const read_type = (id: string) =>
      JSON.parse(
        (
          home.prepare('SELECT definition_json FROM worker_types WHERE worker_type=?').get(id) as {
            definition_json: string;
          }
        ).definition_json,
      );
    const read_skill_row = (name: string) =>
      (
        home.prepare('SELECT source_text FROM managed_skills WHERE skill_name=?').get(name) as {
          source_text: string;
        }
      ).source_text;

    assert.equal(read_type('new_worker').label, 'New Worker type');
    assert.equal(
      read_skill_row('panels-worker-new-worker'),
      '---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker type\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nCustom User prose stays.\n',
    );
    assert.equal(read_type('initiative_planning').stages[1].label, 'Proposed Workers');
    assert.equal(read_type('initiative_planning').fields[1].label, 'Proposed Workers');
    assert.equal(read_type('initiative_planning').guidance, 'Sequence: Proposed Workers.');
    assert.equal(
      read_type('initiative_planning').stages[1].instructions,
      'A good Proposed Workers field.',
    );
    assert.equal(
      read_skill_row('panels-worker-initiative-planning'),
      '---\nname: panels-worker-initiative-planning\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nCustom User prose stays.\nProposed Workers -> Done.\n',
    );
    assert.equal(read_type('planner').stages[1].label, 'Proposed Workers');
    assert.equal(read_type('planner').fields[1].label, 'Proposed Workers');
    assert.equal(
      read_skill_row('panels-worker-planner'),
      '---\nname: panels-worker-planner\ndescription: d\n---\n\n# Planner\n## Proposed Workers\nStage: `needs_proposed_tickets`. Owner: worker (display name Worker owned). Result: `proposed_tickets`.\nPackage instructions.\n',
    );
    assert.equal(read_type('custom_plan').stages[1].label, 'Planned Work');
    assert.equal(read_type('custom_plan').guidance, 'Do not touch Proposed Tickets here.');
    assert.equal(
      read_skill_row('panels-worker-custom-plan'),
      '---\nname: panels-worker-custom-plan\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nKeep Proposed Tickets and plain Staff owned prose untouched.\n',
    );
    assert.equal(
      (
        home.prepare("SELECT workflow_json FROM tickets WHERE id='t_old'").get() as {
          workflow_json: string;
        }
      ).workflow_json,
      old_ticket_workflow,
    );
  } finally {
    home.close();
  }

  // Case 3: home where no type name changed still rewrites (display name Staff owned) in skills,
  // while leaving edited new_worker label and # New Worker title untouched.
  const edited = new BetterSqlite3(':memory:');
  try {
    setup_tables(edited);
    edited
      .prepare('INSERT INTO worker_types VALUES (?, 0, ?, 0)')
      .run(
        'new_worker',
        mk_type('new_worker', 'Role Builder', 'Drafting', 'panels-worker-new-worker'),
      );
    edited
      .prepare('INSERT INTO managed_skills VALUES (?, ?, 0)')
      .run(
        'panels-worker-new-worker',
        '---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker\nStage: `needs_brief`. Owner: worker (display name Staff owned). Result: `brief`.\nKeep untouched.\n',
      );
    run_names_step(edited);
    const def = JSON.parse(
      (
        edited
          .prepare("SELECT definition_json FROM worker_types WHERE worker_type='new_worker'")
          .get() as { definition_json: string }
      ).definition_json,
    );
    assert.equal(def.label, 'Role Builder');
    assert.equal(
      (
        edited
          .prepare(
            "SELECT source_text FROM managed_skills WHERE skill_name='panels-worker-new-worker'",
          )
          .get() as { source_text: string }
      ).source_text,
      '---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nKeep untouched.\n',
    );
  } finally {
    edited.close();
  }

  // Case 4: after a real upgrade, write_skill_home refreshes old SKILL.md files on disk and
  // every Worker type saves cleanly with no conflict or stale skill.
  const upgraded_root = mkdtempSync(join(tmpdir(), 'panels-worker-names-'));
  roots.push(upgraded_root);
  const upgraded_path = join(upgraded_root, 'planner.db');
  createDatabaseFromSeed(upgraded_path, application_schema_seed, () => {}).close();
  const step_index = SCHEMA_STEPS.findIndex(
    (step) => step.revision === worker_type_names_step.revision,
  );
  assert(step_index > 0);
  const before_names = SCHEMA_STEPS.slice(0, step_index);
  const through_names = SCHEMA_STEPS.slice(0, step_index + 1);
  const seed_old = new BetterSqlite3(upgraded_path);
  try {
    seed_old.prepare('UPDATE alembic_version SET version_num=?').run(before_names.at(-1)!.revision);
    seed_old
      .prepare(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES ('home','Home','server','jade',1)",
      )
      .run();
    const coding_def = JSON.parse(
      mk_type('coding', 'Coding', 'Implementation', 'panels-worker-coding', 'Follow the Brief.'),
    );
    coding_def.stages[1].id = 'needs_implementation';
    coding_def.stages[1].gating_field = 'implementation';
    coding_def.fields[1].id = 'implementation';
    const plan_def = JSON.parse(
      mk_type(
        'initiative_planning',
        'Initiative Planning',
        'Proposed Tickets',
        'panels-worker-initiative-planning',
        'Sequence: **Brief → Proposed Tickets → Done**.',
      ),
    );
    const old_body = (def: typeof coding_def) =>
      render_workflow_guide({ ...def, worker_profile: def.profile }).replaceAll(
        '(display name Worker owned)',
        '(display name Staff owned)',
      );
    seed_old
      .prepare('INSERT INTO worker_types VALUES (?, ?, ?, 0)')
      .run('coding', 0, JSON.stringify(coding_def));
    seed_old
      .prepare('INSERT INTO worker_types VALUES (?, ?, ?, 0)')
      .run('initiative_planning', 1, JSON.stringify(plan_def));
    const old_coding_skill = `---\nname: "panels-worker-coding"\ndescription: "Coding"\n---\n\n${old_body(coding_def)}`;
    const old_plan_skill = `---\nname: "panels-worker-initiative-planning"\ndescription: "Planning"\n---\n\n${old_body(plan_def)}`;
    seed_old
      .prepare('INSERT INTO managed_skills VALUES (?, ?, 0)')
      .run('panels-worker-coding', old_coding_skill);
    seed_old
      .prepare('INSERT INTO managed_skills VALUES (?, ?, 0)')
      .run('panels-worker-initiative-planning', old_plan_skill);
    for (const [skill_name, content] of [
      ['panels-worker-coding', old_coding_skill],
      ['panels-worker-initiative-planning', old_plan_skill],
    ]) {
      const dir = join(upgraded_root, 'skills', skill_name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), content);
    }
  } finally {
    seed_old.close();
  }
  applySchemaSteps(upgraded_path, through_names, {
    head_revision: worker_type_names_step.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const upgraded_db = createDatabase(upgraded_path);
  try {
    write_skill_home(upgraded_db, upgraded_root);
    assert.deepEqual(upgraded_db.read(stale_references), []);
    for (const type_id of ['coding', 'initiative_planning']) {
      const loaded = upgraded_db.read((sql) => read_definition(sql, type_id));
      const skill = upgraded_db.read((sql) =>
        read_skill(sql, loaded.worker_profile.specialist_skill),
      );
      const skill_path = join(
        upgraded_root,
        'skills',
        loaded.worker_profile.specialist_skill,
        'SKILL.md',
      );
      const synced_before_save = readFileSync(skill_path, 'utf8');
      assert.equal(synced_before_save.includes('(display name Staff owned)'), false);
      assert.equal(synced_before_save.includes('(display name Worker owned)'), true);
      assert.equal(skill.source_text.includes('(display name Staff owned)'), false);
      assert.equal(skill.source_text.includes('(display name Worker owned)'), true);
      assert.equal(
        render_worker_guide(workflow_from_preset(loaded), skill.source_text).includes(
          'The specialist text above supplies the saved instructions.',
        ),
        true,
      );
      const next = { ...loaded, guidance: `${loaded.guidance}\nUpdated after upgrade.` };
      const saved = save_worker_type_definition(
        upgraded_db,
        next,
        null,
        { now: 100, database_parent: upgraded_root, author: OWNER },
        loaded,
      );
      assert.equal(saved.guidance, next.guidance);
      const published = readFileSync(skill_path, 'utf8');
      assert.equal(published.includes('(display name Worker owned)'), true);
      assert.equal(published.includes('Updated after upgrade.'), true);
    }
  } finally {
    upgraded_db.close();
  }
});
