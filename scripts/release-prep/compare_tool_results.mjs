// node scripts/release-prep/compare_tool_results.mjs PREVIOUS_CHECKOUT
// Both checkouts need server dependencies. Only invented conversations enter this file.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ids, insert, snapshot, upgrade } from './chat_sample.mjs';
import { create_database_backup } from '../../server/environments/backup/capture.ts';
import { restore_database_snapshot } from '../../server/environments/backup/restore.ts';
import { createDatabase, openResultCompactionDatabase } from '../../server/core/database/index.ts';
import { expand_tool_results } from '../../server/core/database/tools/expand_tool_results.ts';
import { compact_results } from '../../server/conversation/record/data/compact_results.ts';
import { ConversationStore } from '../../server/conversation/record/data/store.ts';
import { ToolCallFinishedEventPayload } from '../../server/conversation/events.ts';

const old = resolve(process.argv[2], 'server');
const current = resolve(import.meta.dirname, '../../server');
const load = (root, file) => import(pathToFileURL(join(root, file)).href);
const { createDatabaseFromSeed } = await load(old, 'core/database/index.ts');
const { application_schema_seed } = await load(old, 'core/database/admission.ts');
const { seed_home_machine_row } = await load(old, 'environments/bootstrap.ts');
const { build_facts_batch } = await load(old, 'conversation/record/data/rebuild_facts.ts');
const folder = mkdtempSync(join(tmpdir(), 'tool-results-'));
const path = join(folder, 'sample.db');
const mixed = join(folder, 'mixed.db');

async function compare(file, root) {
  const { require_application_schema } = await load(root, 'core/database/admission.ts');
  const { createDatabase } = await load(root, 'core/database/index.ts');
  const { read_page } = await load(root, 'conversation/views/data/storage.ts');
  const { read_history } = await load(root, 'conversation/reads.ts');
  const { search_messages } = await load(root, 'conversation/search/read.ts');
  const { search_query } = await load(root, 'conversation/search/contracts.ts');
  require_application_schema(file);
  const db = createDatabase(file);
  try {
    return ids.map((id) => {
      const view = snapshot(db, read_page, id);
      const history = db.read((sql) => {
        const hash = createHash('sha256');
        let after = 0;
        for (;;) {
          const page = read_history(sql, {
            conversation_id: id,
            after,
            before: null,
            limit: 100,
            message_rows: true,
          });
          hash.update(JSON.stringify(page));
          if (!page.has_more) break;
          after = page.events.at(-1).sequence;
        }
        return hash.digest('hex');
      });
      const hits = search_messages(
        file,
        { kind: 'owner', id: 'owner' },
        search_query({ query: 'Orchard' + id }),
      );
      if (hits?.messages.length !== 1 || hits.messages[0].conversation_id !== id)
        throw Error('Missing search hit');
      return { view, history, search: JSON.stringify(hits) };
    });
  } finally {
    db.close();
  }
}

function convert(partial) {
  const db = openResultCompactionDatabase(path);
  try {
    const batch = compact_results(db);
    if (partial) {
      for (let n = 0; n < 200; n++) if (!batch()) throw Error('Expected more results');
    } else while (batch()) {}
    return db.read((sql) => sql.get('SELECT count(*) n FROM conversation_tool_results').n);
  } finally {
    db.close();
  }
}
try {
  const original = createDatabaseFromSeed(path, application_schema_seed, seed_home_machine_row);
  try {
    ids.forEach((id, i) => original.write((tx) => insert(tx, id, i, build_facts_batch, true)));
  } finally {
    original.close();
  }
  const before = await compare(path, old);
  upgrade(path);
  const during = convert(true);
  const snapshotPath = await create_database_backup(path, join(folder, 'backups'), 'a'.repeat(40));
  await restore_database_snapshot(snapshotPath, mixed, { live_stopped: true });
  const checks = [await compare(mixed, current)];
  expand_tool_results(mixed);
  checks.push(await compare(mixed, old));
  const after = convert(false);
  checks.push(await compare(path, current));
  const home = createDatabase(path);
  const result = new ToolCallFinishedEventPayload({
    tool_call_id: 'new',
    tool_call_status: 'failed',
    detail: 'Later result 🌿'.repeat(500),
  });
  let seq;
  try {
    home.write((tx) => insert(tx, 'new', 1, build_facts_batch));
    seq = new ConversationStore(home).append_event('new', result).sequence;
  } finally {
    home.close();
  }
  expand_tool_results(path);
  const { ConversationStore: OldStore } = await load(old, 'conversation/record/data/store.ts');
  const restored = createDatabase(path);
  try {
    if (new OldStore(restored).read_event('new', seq).payload.detail !== result.detail)
      throw Error('Missing new result');
  } finally {
    restored.close();
  }
  checks.push(await compare(path, old));
  const differences = Object.fromEntries(
    ['view', 'history', 'search'].map((key) => [
      key,
      checks.reduce(
        (n, rows) => n + rows.filter((row, i) => row[key] !== before[i][key]).length,
        0,
      ),
    ]),
  );
  console.log(
    JSON.stringify({
      chats: ids.length,
      during,
      after,
      newResults: 1,
      comparisons: checks.length,
      differences,
    }),
  );
  if (!during || during >= after || Object.values(differences).some(Boolean)) process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
