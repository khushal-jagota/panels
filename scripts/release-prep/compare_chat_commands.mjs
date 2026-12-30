// From the new checkout: node --no-warnings scripts/release-prep/compare_chat_commands.mjs OLD_CHECKOUT
// Both checkouts need server dependencies. Only a fresh temporary database is opened.
import { expand_tool_results } from '../../server/core/database/tools/expand_tool_results.ts';
import { ids, insert, snapshot, upgrade } from './chat_sample.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, Worker, workerData, parentPort } from 'node:worker_threads';

async function run({ path, checkout, stage }) {
  const load = (file) => import(pathToFileURL(resolve(checkout, 'server', file)).href);
  const { createDatabaseFromSeed, createDatabase } = await load('core/database/index.ts');
  const { application_schema_seed, require_application_schema } = await load(
    'core/database/admission.ts',
  );
  const { seed_home_machine_row } = await load('environments/bootstrap.ts');
  const { read_page } = await load('conversation/views/data/storage.ts');
  const { build_facts_batch } = await load('conversation/record/data/rebuild_facts.ts');
  if (stage !== 'before') require_application_schema(path);
  const db =
    stage === 'before'
      ? createDatabaseFromSeed(path, application_schema_seed, seed_home_machine_row)
      : createDatabase(path);
  try {
    if (stage === 'before')
      ids.forEach((id, i) => db.write((tx) => insert(tx, id, i, build_facts_batch)));
    if (stage === 'mixed' || stage === 'converted') {
      const { compact_commands } = await load('conversation/record/data/compact_commands.ts');
      const { openCommandCompactionDatabase } = await load('core/database/index.ts');
      const background = openCommandCompactionDatabase(path);
      try {
        const batch = compact_commands(background, path);
        if (stage === 'mixed') {
          for (let n = 0; n < 100; n++) if (!batch()) throw Error('Expected mixed rows');
          db.write((tx) => insert(tx, 'new', 1, build_facts_batch));
        } else while (batch()) {}
      } finally {
        background.close();
      }
    }
    const copies = db.read(
      (sql) =>
        sql.get("SELECT count(*) n FROM conversation_fact_items WHERE command NOT IN ('','panels')")
          .n,
    );
    return {
      copies,
      views: ids.map((id) => snapshot(db, read_page, id)),
      added: stage === 'before' ? null : snapshot(db, read_page, 'new'),
    };
  } finally {
    db.close();
  }
}

if (!isMainThread) parentPort.postMessage(await run(workerData));
else {
  const root = mkdtempSync(join(tmpdir(), 'chat-views-'));
  const path = join(root, 'sample.db');
  const check = (stage, checkout) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { stage, checkout, path },
      });
      worker.once('error', reject);
      worker.once('message', resolve);
    });
  try {
    const old = resolve(process.argv[2]);
    const current = resolve(import.meta.dirname, '../..');
    const before = await check('before', old);
    upgrade(path);
    const mixed = await check('mixed', current);
    expand_tool_results(path);
    const mixedRollback = await check('rollback', old);
    upgrade(path);
    const converted = await check('converted', current);
    expand_tool_results(path);
    const rollback = await check('rollback', old);
    const differences = [mixed, mixedRollback, converted, rollback].reduce(
      (count, result) =>
        count +
        result.views.filter((view, i) => view !== before.views[i]).length +
        Number(result.added !== mixed.added),
      0,
    );
    const counts = {
      chats: ids.length,
      added: 1,
      before: before.copies,
      mixed: mixed.copies,
      after: converted.copies,
      differences,
    };
    console.log(JSON.stringify(counts));
    if (differences || !(before.copies > mixed.copies && mixed.copies > 0) || converted.copies)
      process.exitCode = 1;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
