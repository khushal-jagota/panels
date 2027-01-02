import { MemoryFolder } from '../../../../memory/folder.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { retired_manager_section, prepare_agent_home } from '../../../../agent_homes/agent_home.ts';
import { AttachmentUploadService } from '../../../../conversation/attachment_uploads/service.ts';
import { clear_abandoned_server_state } from '../../../../core/abandoned_state_cleanup.ts';
import { require_application_schema } from '../../../../core/database/admission.ts';
import type { ApplicationSchemaSeed } from '../../../../core/database/contracts.ts';
import { applySchemaSteps, createDatabase } from '../../../../core/database/index.ts';
import { PYTHON_BASELINE_SEED } from '../../../../core/database/schema_steps/baseline.ts';
import { SCHEMA_STEPS } from '../../../../core/database/schema_steps/contracts.ts';
import { seed_home_machine_row } from '../../../bootstrap.ts';
import { export_goal_files, remove_goal_files } from '../../retired_goal_files.ts';
import {
  old_saved_keys,
  prepare_assertions,
  require_upgrade_assertions,
} from './upgrade_assertions.ts';
import { SavedKeys } from '../../../../connections/keys/index.ts';
import { saved_keys_at } from '../../../../testing/saved_keys.ts';
import { SEED_PATH } from '../../../release/migrations.ts';

export function release_seeds(): ApplicationSchemaSeed[] {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
  // The release check adds the candidate to a temporary copy of the pinned history.
  const [released, candidate] = readFileSync(
    new URL('./release_history.txt', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n');
  assert.match(released, /^[a-f0-9]{40}$/);
  const commits = git('log', '--first-parent', '--format=%H', released, '--', ':/' + SEED_PATH);
  assert(commits, 'The installer check needs the pinned release history');
  const history = commits.split('\n');
  if (candidate) {
    assert.match(candidate, /^[a-f0-9]{40}$/);
    // Keep checking every step since the last publication even when the candidate adds a step.
    require_upgrade_assertions(
      JSON.parse(git('show', history[0] + ':' + SEED_PATH)).alembicRevision,
    );
    history.unshift(candidate);
  }
  const seeds = new Map<string, ApplicationSchemaSeed>();
  for (const commit of history) {
    const seed: ApplicationSchemaSeed = JSON.parse(git('show', commit + ':' + SEED_PATH));
    if (!seeds.has(seed.alembicRevision)) seeds.set(seed.alembicRevision, seed);
  }
  assert(
    seeds.size >= 17,
    `Expected at least 17 release schemas, found ${seeds.size}. Fetch the full history of main.`,
  );
  assert(seeds.has(manager_preparation), 'Missing the Manager preparation release');
  return [...seeds.values()];
}

export const manager_preparation = 'ts_20261217_manager_terms';
const manager_report = 'artifacts/report.txt';
const OLD_KEY_FILE = 'credential-secrets/key';

export function prepare_legacy_home(
  path: string,
  revision: string,
  preparation: ApplicationSchemaSeed,
) {
  const steps = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === manager_preparation) + 1,
  );
  if (!steps.some((step) => step.previous_revision === revision)) return revision;
  export_goal_files(path, '2026-12-12');
  applySchemaSteps(path, steps, {
    head_revision: preparation.alembicRevision,
    expected_statements: preparation.statements,
    baseline: PYTHON_BASELINE_SEED,
    refuse_pending: false,
  });
  remove_goal_files(path);
  return preparation.alembicRevision;
}

export function populate_home(path: string, revision: string, with_folders: boolean) {
  const data = dirname(path);
  const put = (name: string, contents: string | Buffer) => {
    const file = join(data, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const db = createDatabase(path);
  try {
    // A release after the move to Connections holds its keys sealed. An older one gets its old key
    // from the assertion of that step.
    const [saved] = old_saved_keys.credentials;
    const key_revision = db.read((sql) =>
      sql.get("SELECT 1 FROM sqlite_schema WHERE name='connection_keys'"),
    )
      ? saved_keys_at(db, path).save({ ...saved!.metadata, secret: saved!.secret }).revision
      : 4;
    const check = db.write((tx) => {
      seed_home_machine_row(tx);
      tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('p','Garden',1,1)");
      const has_manager_ids = tx.get(
        "SELECT 1 FROM sqlite_schema WHERE name='manager_id_replacements'",
      );
      const manager = has_manager_ids ? 'm_garden' : 'si_garden';
      tx.run(
        `INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at)
        VALUES(?,'Garden','p','codex','model',1,1)`,
        [manager],
      );
      if (with_folders) {
        const folder = has_manager_ids ? 'managers/m_garden' : 'sprint-items/si_garden';
        put('files/' + folder + '/' + manager_report, 'report');
        const section = retired_manager_section;
        put(`files/${folder}/AGENTS.md`, `Garden\n${section}Sow\n${section}Harvest\n`);
        put(
          'files/' +
            (has_manager_ids ? '.manager-quarantine' : '.sprint-item-quarantine') +
            '/saved',
          'held',
        );
      }
      if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='goals'")) {
        tx.run(`INSERT INTO goals(id,project_id,title,why,kind,active,completed,page,revision,
          created_at,updated_at,employee_backend,employee_launch_model)
          VALUES('g','p','Harvest','Food','binary',1,0,'{"blocks":[]}',1,1,1,'codex','model')`);
        put('files/goals/g/artifacts/notes.txt', 'harvest');
      }
      tx.run(`INSERT INTO conversation_video_uploads(upload_id,destination_json,filename,byte_count,
        received_bytes,state,expires_at,stored_file_id) VALUES
        ('expired','{}','old.txt',3,3,'ready',10,'f_old'),
        ('current','{}','new.txt',3,3,'ready',30,'f_new')`);
      return prepare_assertions(tx, revision);
    });
    put(OLD_KEY_FILE, Buffer.from(old_saved_keys.key_hex, 'hex'));
    put('files/video-uploads/expired', 'old');
    put('files/video-uploads/current', 'new');
    put('executor-uploads/partial', 'partial');
    put(
      'memory/choices.json',
      JSON.stringify({
        notes_model: { backend_key: 'garden', model_id: 'tiny' },
        memory_model: { backend_key: 'garden', account_id: 'saved', model_id: null },
      }),
    );
    put('files/tickets/t_garden/artifacts/report.txt', 'ticket');
    return {
      goals: existsSync(join(data, 'files/goals')),
      manager: with_folders,
      key_revision,
      check,
    };
  } finally {
    db.close();
  }
}

export function check_saved_files(path: string, goals: boolean, legacy: boolean) {
  const files = join(dirname(path), 'files');
  const read = (file: string) => readFileSync(join(files, file), 'utf8');
  assert.equal(read('video-uploads/current'), 'new');
  assert.equal(read('tickets/t_garden/artifacts/report.txt'), 'ticket');
  // A return to the old version needs this file for its own keys.
  assert.equal(readFileSync(join(dirname(path), OLD_KEY_FILE), 'hex'), old_saved_keys.key_hex);
  if (goals) {
    const archive = 'chief/artifacts/goals/g/';
    assert(!existsSync(join(files, 'goals')));
    assert.equal(read(archive + 'artifacts/notes.txt'), 'harvest');
    assert.equal(JSON.parse(read(archive + 'goal.json')).title, 'Harvest');
  }
  if (legacy) {
    assert.equal(read('sprint-items/si_garden/' + manager_report), 'report');
    assert.equal(read('.sprint-item-quarantine/saved'), 'held');
    assert(!existsSync(join(files, 'managers')));
    assert(!existsSync(join(files, '.manager-quarantine')));
  }
}

export async function check_upgraded_home(path: string, before: ReturnType<typeof populate_home>) {
  const data = dirname(path);
  const read = (file: string) => readFileSync(join(data, 'files', file), 'utf8');
  const memory = new MemoryFolder(path);
  memory.upgrade_accounts(() => 'work');
  memory.upgrade_accounts(() => 'other');
  assert.equal(memory.read_choices()?.notes_model?.account_id, 'work');
  assert.equal(memory.read_choices()?.memory_model?.account_id, 'saved');
  await clear_abandoned_server_state(path);
  require_application_schema(path);
  const db = createDatabase(path);
  try {
    new AttachmentUploadService(db, path, { now: () => 20 }).recover_and_cleanup();
    db.read((sql) => {
      assert.deepEqual(sql.all('SELECT * FROM pragma_foreign_key_check'), []);
      before.check(sql);
      assert.deepEqual(
        sql.all('SELECT upload_id,state FROM conversation_video_uploads ORDER BY upload_id'),
        [
          { upload_id: 'current', state: 'ready' },
          { upload_id: 'expired', state: 'cancelled' },
        ],
      );
    });
    const saved_keys = new SavedKeys(
      db,
      {
        db_path: path,
        old_credential_key_path: join(data, OLD_KEY_FILE),
        backup_dir: join(data, 'backups'),
      },
      () => 20,
    );
    saved_keys.move_old_values();
    const [saved] = old_saved_keys.credentials;
    const moved = saved_keys.resolve(saved!.metadata.reference);
    assert.deepEqual(moved.secret, saved!.secret);
    assert.equal(moved.metadata.revision, before.key_revision);
  } finally {
    db.close();
  }
  assert(!existsSync(join(data, 'executor-uploads')));
  assert(!existsSync(join(data, 'files/video-uploads/expired')));
  check_saved_files(path, before.goals, false);
  if (before.manager) {
    assert(!existsSync(join(data, 'files/sprint-items')), 'Old Manager folder still exists');
    assert(!existsSync(join(data, 'files/.sprint-item-quarantine')));
    assert.equal(read('managers/m_garden/' + manager_report), 'report');
    assert.equal(read('.manager-quarantine/saved'), 'held');
    await prepare_agent_home(join(data, 'files/managers/m_garden'), 'manager');
    assert.equal(
      read('managers/m_garden/AGENTS.md'),
      `Garden\n${retired_manager_section}Sow\n${retired_manager_section}Harvest\n`,
    );
    await prepare_agent_home(
      join(data, 'files/managers/m_garden'),
      'manager',
      undefined,
      false,
      true,
    );
    assert.equal(read('managers/m_garden/AGENTS.md'), 'Garden\nSow\nHarvest\n');
  }
}
