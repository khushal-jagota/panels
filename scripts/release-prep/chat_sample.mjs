import { application_schema_seed as seed } from '../../server/core/database/admission.ts';
import { SCHEMA_STEPS } from '../../server/core/database/schema_steps/contracts.ts';
import { applySchemaSteps } from '../../server/core/database/index.ts';
import { createHash } from 'node:crypto';
import { event_json } from '../../server/conversation/record/data/tool_results.ts';

export const ids = Array.from({ length: 200 }, (_, i) => String(1000 + i));
export function insert(tx, id, index, build, results = false) {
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
  if (results) {
    tx.run('UPDATE conversations SET identity_environment_variables=? WHERE conversation_id=?', [
      JSON.stringify([['PLAN_ACTOR', 'chief']]),
      id,
    ]);
    add('agent_message', {
      content: [{ piece: 'text', text: 'Orchard' + id }],
    });
  }
  const title = 'Run panels send-message --owner';
  const cli = index % 2 ? 'panels' : 'staff';
  const finish = (i, failed) =>
    add('tool_call_finished', {
      tool_call_id: String(i),
      tool_call_status: failed ? 'failed' : 'completed',
      detail:
        results && (failed || i % 25 === 0)
          ? ('Result ' + i + ' 🌿 "quoted"\n').repeat(100 + i * 2)
          : 'Result ' + i,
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

export function snapshot(db, read, id) {
  return db.read((sql) => {
    const hash = createHash('sha256');
    hash.update(
      JSON.stringify(
        sql
          .all(
            `SELECT e.sequence,e.kind,e.created_at,e.payload,i.title FROM conversation_events e
       LEFT JOIN conversation_fact_items i USING(conversation_id,sequence)
       WHERE e.conversation_id=? ORDER BY e.sequence`,
            [id],
          )
          .map((row) => ({
            ...row,
            payload: event_json(
              sql,
              { conversation_id: id, sequence: row.sequence },
              row.kind,
              row.payload,
            ),
          })),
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

export function upgrade(path) {
  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: seed.alembicRevision,
    expected_statements: seed.statements,
    refuse_pending: false,
    baseline: null,
  });
}
