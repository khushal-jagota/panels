import type { SchemaStepBody } from './contracts.ts';

/** Partial and secondary indexes that keep hot queries off full-table scans on large tables. */
export const hot_partial_indexes_step: SchemaStepBody = {
  revision: 'ts_20270318_hot_partial_indexes',
  apply(tx) {
    tx.run(
      "CREATE INDEX IF NOT EXISTS executor_commands_child_start ON executor_commands(child_id, command_sequence) WHERE operation='start'",
    );
    tx.run(
      "CREATE INDEX IF NOT EXISTS messages_open ON messages(conversation_id, state, queue_order) WHERE state IN ('waiting','sending','uncertain')",
    );
    tx.run(
      "CREATE INDEX IF NOT EXISTS messages_waiting_unassigned ON messages(recipient_kind, recipient_id) WHERE state='waiting' AND conversation_id IS NULL",
    );
    tx.run(
      "CREATE INDEX IF NOT EXISTS watch_scripts_waiting_test ON watch_scripts(id) WHERE test IS NOT NULL AND json_extract(test,'$.state')='waiting'",
    );
    tx.run(
      'CREATE INDEX IF NOT EXISTS notification_attention_edges_undecided ON notification_attention_edges(subject_kind, occurred_at) WHERE decided=0',
    );
    tx.run(
      'CREATE INDEX IF NOT EXISTS conversation_message_pages_message ON conversation_message_pages(message_id, sequence, place) WHERE message_id IS NOT NULL',
    );
    tx.run(
      'CREATE INDEX IF NOT EXISTS ticket_step_attempts_ticket ON ticket_step_attempts(ticket_id, attempt_id)',
    );
  },
};
