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
    const limit = JSON.stringify({
      ending: 'failed',
      error_summary: 'Codex is at its usage limit.',
    });
    event('unread', 4, 'turn_ended', limit);
    event('failed', 1, 'turn_ended', '{"ending":"failed"}');
    event('failed', 2, 'tool_call_finished');
    event('quiet', 1, 'turn_ended', limit);
    event('quiet', 2, 'prompt');
    event('quiet', 3, 'tool_call_finished');
    tx.run("INSERT INTO conversation_background_tasks VALUES('failed','task','Task')");
    // Work that the agent starts alone also clears it.
    event('resumed', 1, 'turn_ended', limit);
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
    {
      conversation_id: 'unread',
      durable: { ...facts(true, true, false, 'unread:2'), account_used_up: true },
    },
  ]);
  expect(database.read(readAllDurableFacts)).toEqual(
    [...named, { conversation_id: 'quiet', durable: facts(false, false, false) }].sort((a, b) =>
      a.conversation_id.localeCompare(b.conversation_id),
    ),
  );
});
