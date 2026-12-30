// From the new checkout: node --no-warnings scripts/release-prep/compare_chat_commands.mjs OLD_CHECKOUT
// Both checkouts need server dependencies. Only a fresh temporary database is opened.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, Worker, workerData, parentPort } from 'node:worker_threads';

const ids = Array.from({ length: 200 }, (_, i) => String(1000 + i));
function insert(tx, id, index, build) {
  tx.run(
    "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at) VALUES(?,'codex','sample','full',0,1)",
    [id],
  );
  let n = 0;
  const add = (kind, body) =>
    tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
      id,
      ++n,
      kind,
      JSON.stringify(body),
      n,
    ]);
  add('agent_turn_started', { reason: 'Read files' });
  const title = 'Run panels send-message --owner';
  const cli = index % 2 ? 'panels' : 'staff';
  const finish = (i, failed) =>
    add('tool_call_finished', {
      tool_call_id: String(i),
      tool_call_status: failed ? 'failed' : 'completed',
      detail: 'Result ' + i,
    });
  for (let i = 0; i < 140; i++) {
    let command = 'echo ' + index + '-' + i;
    if (i === 6) command = '';
    if (i === 7) command = undefined;
    if (i === 25) command = cli + ' send-message --owner';
    if (i === 102) command = 'echo "staff send-message"';
    add('tool_call_started', {
      tool_call_id: String(i),
      tool_kind: 'execute',
      title: i >= 5 && i <= 7 ? title : 'Bash',
      detail: JSON.stringify({ command }),
    });
    if (i === 7 || i === 25)
      add('message_to_owner', {
        sender: { kind: 'ticket', id: 'w' },
        sender_label: 'Worker',
        recipient: { kind: 'owner', id: 'owner' },
        content: [{ piece: 'text', text: 'Read ' + i }],
      });
    if (i !== 38) finish(i, i === 42 + (index % 60));
  }
  add('permission_asked', {
    ask_id: 'a',
    title: 'Continue?',
    detail: null,
    options: [{ option_id: 'yes', label: 'Yes', option_kind: 'allow_once' }],
  });
  add('permission_answered', { ask_id: 'a', option_id: 'yes' });
  add('turn_ended', { ending: 'completed' });
  finish(38, true);
  tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [n, id]);
  while (build(tx, id)) {}
}

function snapshot(db, read, id) {
  return db.read((sql) => {
    const hash = createHash('sha256');
    hash.update(
      JSON.stringify(
        sql.all(
          `SELECT e.sequence,e.kind,e.created_at,e.payload,i.title FROM conversation_events e
       LEFT JOIN conversation_fact_items i USING(conversation_id,sequence)
       WHERE e.conversation_id=? ORDER BY e.sequence`,
          [id],
        ),
      ),
    );
    for (const lens of ['focus', 'team', 'full']) {
      const scopes = [{ kind: 'timeline', key: null }];
      for (const scope of scopes) {
        let cursor = null;
        do {
          const page = read(sql, id, lens, { scope, cursor });
          hash.update(JSON.stringify(page));
          for (const item of page.items)
            if (item.kind === 'turn' || item.kind === 'work_group')
              scopes.push({ kind: item.kind, key: item.key });
          cursor = page.older;
        } while (cursor);
      }
    }
    return hash.digest('hex');
  });
}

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
  const check = (stage, checkout) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { stage, checkout, path: join(root, 'sample.db') },
      });
      worker.once('error', reject);
      worker.once('message', resolve);
    });
  try {
    const old = resolve(process.argv[2]);
    const current = resolve(import.meta.dirname, '../..');
    const before = await check('before', old);
    const mixed = await check('mixed', current);
    const mixedRollback = await check('rollback', old);
    const converted = await check('converted', current);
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
