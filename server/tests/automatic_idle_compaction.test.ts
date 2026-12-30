import { expect, test } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import { create } from './ticket_fixture.ts';
import { TokenUsageReported } from '../conversation/backends/contracts.ts';
import { may_start_turn } from '../tickets/data/index.ts';

// The sweep must not spend a provider turn for a small, unknown, finished, or stopped conversation.
// A finished Ticket is the turn hook's answer, wired as the server wires it.
test('idle compaction requires a large recorded count, an unfinished ticket, and a live child', async () => {
  let now = 100;
  const f = setup({
    record: { integer_now: () => now, may_start_turn },
    core: {
      unix_time_now: () => now,
      monotonic_now: () => now,
      idle_child_stop_after_seconds: 10000,
    },
  });
  const ticket = create(f.database);
  await f.start();
  f.database.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['core', ticket.id]),
  );
  await f.send();
  const child = f.children[0];
  await child.emit(new TokenUsageReported({ context_input_tokens: 29999 }));
  await child.finish();
  await f.core.wait_until_quiescent();
  now += 50 * 60;
  const due = () =>
    f.store.conversations_due_for_automatic_compaction({
      due_at_or_before: now - 3000,
      activity_after: now - 3600,
    });
  expect(due()).toEqual([]);
  const setCount = (count: number | null) =>
    f.database.write((tx) =>
      tx.run(
        "UPDATE conversation_events SET payload=json_set(payload,'$.context_input_tokens',?) WHERE conversation_id='core' AND kind='token_usage'",
        [count],
      ),
    );
  setCount(null);
  expect(due()).toEqual([]);
  setCount(30000);
  expect(due()).toEqual(['core']);
  f.database.write((tx) =>
    tx.run(
      "UPDATE tickets SET stage='done',stage_reviewers='{}',ceiling='done',ceiling_holder=json_object('kind','owner','id','owner'),pending_proposal=NULL WHERE id=?",
      [ticket.id],
    ),
  );
  expect(due()).toEqual([]);
  const selection = f.store.conversations_due_for_automatic_compaction.bind(f.store);
  f.store.conversations_due_for_automatic_compaction = () => ['core'];
  await f.core.sweep_idle_children();
  await f.core.wait_until_quiescent();
  expect((await child.inspect()).delivered_text).toEqual(['Role\n\none']);
  f.store.conversations_due_for_automatic_compaction = selection;
  f.database.write((tx) =>
    tx.run("UPDATE tickets SET stage='needs_implementation' WHERE id=?", [ticket.id]),
  );
  await f.core.sweep_idle_children();
  await f.core.wait_until_quiescent();
  expect((await child.inspect()).delivered_text).toEqual(['Role\n\none', '/compact']);
});

test('idle sweep leaves a machine asleep, and does not restart a stopped child for compaction', async () => {
  let now = 100;
  const f = setup({
    record: { integer_now: () => now },
    core: { unix_time_now: () => now, monotonic_now: () => now },
  });
  await f.start();
  await f.send();
  const child = f.children[0];
  await child.emit(new TokenUsageReported({ context_input_tokens: 30000 }));
  await child.finish();
  await f.core.wait_until_quiescent();
  const prompts = () =>
    f.store.read_events_after('core', 0).filter((event) => event.payload.kind === 'prompt');
  const sleeps = (since: number | null) =>
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO machine_presence(machine_id,last_lease_at_ms,asleep_since_ms) SELECT machine_id,1,? FROM conversations WHERE conversation_id='core' ON CONFLICT(machine_id) DO UPDATE SET asleep_since_ms=excluded.asleep_since_ms",
        [since],
      ),
    );
  const sweep_after = async (minutes: number) => {
    now += minutes * 60;
    await f.core.sweep_idle_children();
    await f.core.wait_until_quiescent();
  };
  sleeps(1);
  // The stop is due at 30 minutes, and the compaction at 50.
  await sweep_after(31);
  await sweep_after(20);
  expect(f.core.conversation_state('core')?.child).toBe(child);
  expect(prompts()).toHaveLength(1);
  sleeps(null);
  now -= 20 * 60;
  await sweep_after(0);
  expect(f.core.conversation_state('core')?.child).toBeNull();
  await sweep_after(19);
  expect(f.children).toHaveLength(1);
  expect(prompts()).toHaveLength(1);
});

test('old usage and a later turn without a measurement never qualify the sweep', async () => {
  let now = 100;
  const f = setup({
    record: { integer_now: () => now },
    core: {
      unix_time_now: () => now,
      monotonic_now: () => now,
      idle_child_stop_after_seconds: 10000,
    },
  });
  await f.start();
  await f.send();
  const child = f.children[0];
  await child.emit(new TokenUsageReported({ input_tokens: 100000 }));
  await child.finish();
  await f.core.wait_until_quiescent();
  const due = () =>
    f.store.conversations_due_for_automatic_compaction({
      due_at_or_before: now - 3000,
      activity_after: now - 3600,
    });
  now += 3000;
  expect(due()).toEqual([]);
  f.database.write((tx) =>
    tx.run(
      "UPDATE conversation_events SET payload=json_set(payload,'$.context_input_tokens',40000) WHERE conversation_id='core' AND kind='token_usage'",
    ),
  );
  expect(due()).toEqual(['core']);
  await f.send('next', 'sender-two');
  await child.finish();
  await f.core.wait_until_quiescent();
  now += 3000;
  expect(due()).toEqual([]);
});
