/** Risk: a faster search for the pending prompt of a run finds the prompt of another turn or child. */
import { expect, test } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { ExecutorStore } from './runs.ts';

test('a run names only the newest prompt of its own child and turn, while that turn has no answer', () => {
  const database = fixture();
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const command = (
    command_id: string,
    options: { child_id?: string; turn?: number; operation?: string; state?: string } = {},
  ) => {
    const { child_id = 'child', turn = 2, operation = 'write_prompt', state = 'waiting' } = options;
    const content = [{ text: command_id }];
    const child_command = {
      command_id,
      child: { executor_incarnation: incarnation, child_id, conversation_id: 'c' },
      turn: { conversation_id: 'c', turn_number: turn },
      operation: 'write_prompt',
      arguments: {
        kind: 'write_prompt',
        content,
        sender_content: content,
        sender_label: 'Invented',
        mode: 'queue',
      },
    };
    database.write((tx) =>
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id,outcome_json) VALUES(?,?,?,'c',?,?,?,?,1,?,?)",
        [
          command_id,
          incarnation,
          operation,
          child_id,
          turn,
          JSON.stringify({
            command_id,
            command_sequence: 1,
            created_at_vps_ms: 1,
            child_command,
          }),
          state,
          ORIGINAL_MAC_MACHINE_ID,
          state === 'withdrawn'
            ? '{"child_outcome":{"result":{"reason":"executor_process_replaced"}}}'
            : null,
        ],
      ),
    );
  };
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,access,workspace_folder,created_at) VALUES('c','claude','full','/invented',0)",
    );
    tx.run(
      "INSERT INTO machine_runs(conversation_id,executor_incarnation,child_id,principal_kind,principal_id,turn_number,delivery_uncertain,stop_state,machine_id) VALUES('c',?,'child','conversation','c',2,1,'open',?)",
      [incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run(
      "INSERT INTO conversation_lifecycle_facts(conversation_id,kind,identity,turn_number,operation,status) VALUES('c','turn','turn:2',2,'prompt','intent'),('c','attempt','prompt:2',2,'prompt','intent')",
    );
  });
  const store = new ExecutorStore(database, ORIGINAL_MAC_MACHINE_ID);
  const found = () => {
    const [run] = store.retained_runs({ conversation_id: 'c' });
    expect(store.retained_runs('open')).toEqual([run]);
    expect(store.retained_runs()).toEqual([run]);
    return [run!.pending_prompt?.command_id ?? null, run!.prompt_never_taken];
  };
  command('other-turn', { turn: 1 });
  command('other-child', { child_id: 'old-child' });
  command('steer', { operation: 'steer' });
  command('cancel', { operation: 'cancel_running_turn' });
  expect(found()).toEqual([null, false]);
  command('first');
  command('newest', { state: 'withdrawn' });
  command('later-turn', { turn: 3 });
  expect(found()).toEqual(['newest', true]);
  for (const kind of ['turn', 'attempt']) {
    const set = (status: string) =>
      database.write((tx) =>
        tx.run('UPDATE conversation_lifecycle_facts SET status=? WHERE kind=?', [status, kind]),
      );
    set(kind === 'turn' ? 'running' : 'accepted');
    expect(found()).toEqual([null, false]);
    set('intent');
  }
  expect(found()).toEqual(['newest', true]);
});
