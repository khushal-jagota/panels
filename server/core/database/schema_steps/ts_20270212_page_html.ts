/** The HTML that a page of a Manager or The Boss shows. */
import type { SchemaStepBody } from './contracts.ts';

export const page_html_step: SchemaStepBody = {
  revision: 'ts_20270212_page_html',
  apply(tx) {
    tx.run(`CREATE TABLE manager_page_html (
      manager_id TEXT NOT NULL REFERENCES managers(id) ON DELETE CASCADE,
      sha256 TEXT NOT NULL, byte_count INTEGER NOT NULL, html TEXT NOT NULL,
      PRIMARY KEY(manager_id,sha256))`);
  },
};
