/** The cards that The Boss put first in Review, each in its new or skipped pile. */
import type { SchemaStepBody } from './contracts.ts';

export const review_places_step: SchemaStepBody = {
  revision: 'ts_20270210_review_places',
  apply(tx) {
    tx.run(
      "CREATE TABLE review_places (entry_kind TEXT NOT NULL CHECK (entry_kind IN ('ticket','conversation')), entry_id TEXT NOT NULL, place INTEGER NOT NULL, skipped INTEGER NOT NULL CHECK (skipped IN (0,1)), proposal_id INTEGER, placed_at_ms INTEGER NOT NULL, PRIMARY KEY (entry_kind, entry_id))",
    );
  },
};
