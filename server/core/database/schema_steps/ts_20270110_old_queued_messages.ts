import type { SchemaStepBody } from './contracts.ts';

const REASON = 'waited_more_than_one_day_before_an_update';
const NOW = "CAST(strftime('%s','now') AS INTEGER)";
const SENDER_MESSAGE = "json_extract(h.payload,'$.sender_message_id')";
const OLD = `FROM conversation_held_prompts h WHERE h.dispatching=0
  AND NOT COALESCE(json_extract(h.payload,'$.delivery_uncertain'),0)
  AND json_extract(h.payload,'$.snapshot_sent_at_unix_milliseconds')<(${NOW}-86400)*1000`;

/** Older releases forgot a queue at a restart, and this release sends it again. A message that
 * waited more than one day is recorded as not sent instead. Its text stays in the conversation, and
 * its sender gets no notice. A message that perhaps arrived is not changed. */
export const old_queued_messages_step: SchemaStepBody = {
  revision: 'ts_20270110_old_queued_messages',
  apply(tx) {
    // One list for every statement, so that the clock cannot change it on the way.
    tx.run(`CREATE TEMP TABLE old_queued AS SELECT h.held_prompt_id,h.conversation_id,
      ${SENDER_MESSAGE} AS message_id,json_extract(h.payload,'$.canonical') AS words,
      ROW_NUMBER() OVER (PARTITION BY h.conversation_id ORDER BY h.position) AS place ${OLD}`);
    tx.run(`INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
      SELECT o.conversation_id,c.latest_sequence+o.place,'prompt_discarded',
        json_set(json_remove(o.words,'$.mode','$.failure_detail','$.step_decisions'),
          '$.suppression_reason','${REASON}'),${NOW}
      FROM old_queued o JOIN conversations c USING(conversation_id)
      ORDER BY o.conversation_id,o.place`);
    tx.run(`UPDATE conversations SET latest_sequence=latest_sequence+(
        SELECT COUNT(*) FROM old_queued o WHERE o.conversation_id=conversations.conversation_id)
      WHERE conversation_id IN (SELECT conversation_id FROM old_queued)`);
    tx.run(`UPDATE recipient_deliveries SET state='discarded',settled_at=${NOW}*1000,
        outcome='{"fate":"suppressed","reason":"${REASON}"}'
      WHERE submission_id IN (SELECT conversation_id||':'||message_id FROM old_queued)`);
    tx.run(`UPDATE agent_message_acceptances
      SET pending=0,record_json=json_set(record_json,'$.pending',json('false'))
      WHERE submission_id IN (SELECT message_id FROM old_queued)`);
    // A notice is finished. A step whose opener did not go out is due again: the start of the home
    // opens it again, as it does for each opener that never reached delivery.
    // Only a kind that Ticket state derives stays as done. Another kind must go, because its key can
    // be fixed, and a done row then blocks every later notice, such as the next wake of a schedule.
    // This is the rule of finish() in needs/data.ts. It is a copy, because a step must not change.
    tx.run(`DELETE FROM needs WHERE submission_id IN (SELECT message_id FROM old_queued)
      AND (state='stopping' OR need_key GLOB 'review_handoff:*'
        OR kind NOT IN ('step_opener','review_notice','error_alert','memory_notice'))`);
    tx.run(`UPDATE needs SET state='done',submission_id=NULL,updated_at=${NOW}
      WHERE state='in_flight' AND kind<>'step_opener'
      AND submission_id IN (SELECT message_id FROM old_queued)`);
    tx.run(`UPDATE ticket_step_attempts SET opener_dispatch='prepared'
      WHERE state='active' AND turn_number IS NULL
      AND opener_message_id IN (SELECT message_id FROM old_queued)`);
    tx.run(`DELETE FROM conversation_held_prompts
      WHERE held_prompt_id IN (SELECT held_prompt_id FROM old_queued)`);
    tx.run('DROP TABLE old_queued');
  },
};
