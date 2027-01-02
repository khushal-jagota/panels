import type { SchemaStepBody } from './contracts.ts';

/** Partial indexes that keep connection card and open stall queries off full-table scans. */
export const connection_cards_and_stall_indexes_step: SchemaStepBody = {
  revision: 'ts_20270319_connection_cards_and_stall_indexes',
  apply(tx) {
    tx.run(
      "CREATE INDEX IF NOT EXISTS connection_cards_pending ON connection_cards(card_id, created_at) WHERE json_extract(body,'$.state')='pending'",
    );
    tx.run(
      "CREATE INDEX IF NOT EXISTS connection_cards_conversation_pending ON connection_cards(conversation_id, created_at) WHERE json_extract(body,'$.state')='pending'",
    );
    tx.run(
      "CREATE INDEX IF NOT EXISTS connection_cards_running_outcome ON connection_cards(card_id) WHERE json_extract(body,'$.card.outcome')='running'",
    );
    tx.run(
      'CREATE INDEX IF NOT EXISTS stall_findings_open ON stall_findings(finding_key) WHERE cleared_at_ms IS NULL',
    );
  },
};
