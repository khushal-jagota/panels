/**
 * Batching against Mac mailbox custody. A notice submission is one recipient-ledger row. The
 * behavior suite proves the local path; this proves the mailbox path that it does not reach: a
 * submission placed in a mailbox, or held behind a running turn, keeps its notices in flight, and
 * only the ledger's settle finishes or reopens them.
 */
import { expect, test } from 'vitest';
import { setup } from '../tests/conversation_core_fixture.ts';
import {
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryUncertain,
} from '../conversation/contracts.ts';
import {
  decode_recipient_message,
  finish_recipient_delivery,
  mark_recipient_attempt,
} from '../message_delivery/data/recipient_deliveries.ts';
import type { Database } from '../core/database/index.ts';

function seed_notices(database: Database, submission_id: string): void {
  database.write((tx) => {
    for (const [key, kind] of [
      [`review_notice:t_a:1:manager:m`, 'review_notice'],
      [`turn_failure_notice:c:7`, 'turn_failure_notice'],
    ])
      tx.run(
        "INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,submission_id,created_at,updated_at) VALUES (?,?,NULL,'manager','m','s','in_flight',?,1,1)",
        [key, kind, submission_id],
      );
  });
}
const states = (database: Database) =>
  database.read((sql) =>
    sql.all<{ need_key: string; state: string; not_before: number | null }>(
      'SELECT need_key,state,not_before FROM needs ORDER BY need_key',
    ),
  );

test('a notice held in a Mac mailbox stays in flight until the ledger settles it', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  const submission_id = 'notice_mailbox';
  seed_notices(f.database, submission_id);
  await f.send('notices', submission_id);
  const held = (id: string) =>
    f.database.read((sql) =>
      sql.get<{ submission_id: string; attempt_id: string; payload: string }>(
        'SELECT submission_id,attempt_id,payload FROM recipient_deliveries WHERE submission_id=?',
        [`core:${id}`],
      ),
    )!;
  try {
    const row = held(submission_id);
    const message = f.database.read((sql) => decode_recipient_message(sql, 'core', row.payload));
    // Placed in a mailbox, then held again behind the turn: no outcome yet.
    const [dispatch] = mark_recipient_attempt(f.database, 'core', [message], 2, 'mailbox');
    finish_recipient_delivery(f.database, row, new PromptDeliveryQueued({ queue_position: 1 }));
    expect(states(f.database).map((need) => need.state)).toEqual(['in_flight', 'in_flight']);
    // The machine cannot say whether it arrived. The notices are not sent again: the derived one
    // is kept as done, and the written one has nothing left to do.
    finish_recipient_delivery(f.database, dispatch!, new PromptDeliveryUncertain());
    expect(states(f.database)).toEqual([
      { need_key: 'review_notice:t_a:1:manager:m', state: 'done', not_before: null },
    ]);

    // Risk: a lost session refuses every notice, and each refusal comes back at the same short
    // interval without end. Only the ledger sees a refusal that a remote machine reports.
    f.database.write((tx) => tx.run('DELETE FROM needs'));
    seed_notices(f.database, 'notice_refused_0');
    const waits: number[] = [];
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = `notice_refused_${attempt}`;
      f.database.write((tx) => tx.run("UPDATE needs SET state='in_flight',submission_id=?", [id]));
      await f.send('notices', id);
      finish_recipient_delivery(
        f.database,
        held(id),
        new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' }),
      );
      expect(states(f.database).map((need) => need.state)).toEqual(['open', 'open']);
      waits.push(
        f.database.read((sql) =>
          sql.get<{ wait: number }>('SELECT MIN(not_before-updated_at) AS wait FROM needs'),
        )!.wait,
      );
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300, 300]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
