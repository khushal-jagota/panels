import { expect, test } from 'vitest';
import { fixture } from './ticket_fixture.ts';
import { readAllDurableFacts, readDurableFactsFor } from '../conversation/publication/durable.ts';

test('named durable facts match the complete read and omit other conversations', () => {
  const database = fixture();
  database.write((tx) => {
    for (const [id, read_through] of [
      ['read', 1],
      ['unread', 1],
      ['failed', 0],
      ['resumed', 0],
      ['quiet', 0],
      ['recovered', 0],
    ] as const)
      tx.run(
        `INSERT INTO conversations
          (conversation_id,backend_key,model,workspace_folder,access,created_at,owner_read_through_sequence)
          VALUES(?,'codex','model','/synthetic','full',0,?)`,
        [id, read_through],
      );
    const event = (id: string, sequence: number, kind: string, payload = '{}') =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,0)', [id, sequence, kind, payload]);
    event('read', 1, 'message_to_owner', '{"urgent":true}');
    event('unread', 2, 'message_to_owner', '{"urgent":true}');
    event('unread', 3, 'message_to_owner');
    event('failed', 1, 'turn_ended', '{"ending":"failed"}');
    event('failed', 2, 'tool_call_finished');
    event('quiet', 1, 'turn_ended', '{"ending":"failed"}');
    event('quiet', 2, 'prompt');
    event('quiet', 3, 'tool_call_finished');
    event('recovered', 1, 'turn_ended', '{"ending":"failed"}');
    event('recovered', 2, 'turn_ended', '{"ending":"completed"}');
    tx.run("INSERT INTO conversation_background_tasks VALUES('failed','task','Task')");
    // Work that the agent starts alone also clears it.
    event('resumed', 1, 'turn_ended', '{"ending":"failed"}');
    event('resumed', 2, 'agent_turn_started');
  });
  const named = database.read((sql) =>
    readDurableFactsFor(sql, ['unread', 'read', 'failed', 'resumed', 'missing']),
  );
  const facts = (
    message_for_owner: boolean,
    last_turn_failed: boolean,
    task: boolean,
    unread_urgent_message: string | null = null,
  ) => ({
    unread_urgent_message,
    message_for_owner,
    last_turn_failed,
    has_live_background_task: task,
    turn_starting: false,
  });
  expect(named).toEqual([
    { conversation_id: 'failed', durable: facts(false, true, true) },
    { conversation_id: 'read', durable: facts(false, false, false) },
    { conversation_id: 'resumed', durable: facts(false, false, false) },
    { conversation_id: 'unread', durable: facts(true, false, false, 'unread:2') },
  ]);
  expect(database.read(readAllDurableFacts)).toEqual(
    [
      ...named,
      { conversation_id: 'quiet', durable: facts(false, false, false) },
      { conversation_id: 'recovered', durable: facts(false, false, false) },
    ].sort((a, b) => a.conversation_id.localeCompare(b.conversation_id)),
  );
  // A start on a cold disk took seconds when it read the wide row or the large index of all
  // events for each conversation. Only a failed turn may ask that index.
  const plan = database.read((sql) => {
    let details: string[] = [];
    readAllDurableFacts({
      ...sql,
      all: <T>(statement: string) => {
        details = sql
          .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement}`)
          .map(({ detail }) => detail);
        return [] as T[];
      },
    });
    return details;
  });
  expect(plan).toContain('SCAN c USING COVERING INDEX conversation_owner_read');
  expect(
    plan
      .filter((detail) => detail.includes(' conversation_event'))
      .every((detail) => detail.includes('USING COVERING INDEX')),
  ).toBe(true);
  expect(plan.filter((detail) => detail.includes(' conversation_event_kind '))).toHaveLength(1);
  expect(plan.join()).not.toContain('sqlite_autoindex_conversations_1');
});
