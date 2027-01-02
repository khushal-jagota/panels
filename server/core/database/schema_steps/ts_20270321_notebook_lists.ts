import { randomUUID } from 'node:crypto';
import type { SchemaStepBody } from './contracts.ts';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Lists with their rows, columns and views, and the links that stand in fields. */
export const notebook_lists_step: SchemaStepBody = {
  revision: 'ts_20270321_notebook_lists',
  apply(tx, data) {
    tx.run(`CREATE TABLE notebook_lists (
      number INTEGER PRIMARY KEY,
      list_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      new_pages_get TEXT,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
    )`);
    tx.run(`CREATE TABLE notebook_rows (
      list_id TEXT NOT NULL REFERENCES notebook_lists(list_id),
      page_id TEXT NOT NULL REFERENCES notebook_pages(page_id),
      place TEXT NOT NULL,
      PRIMARY KEY(list_id,page_id)
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_notebook_rows_place ON notebook_rows(list_id,place)');
    tx.run('CREATE INDEX idx_notebook_rows_page ON notebook_rows(page_id)');
    tx.run(`CREATE TABLE notebook_columns (
      source_id TEXT NOT NULL,
      field_id TEXT NOT NULL,
      place TEXT NOT NULL,
      PRIMARY KEY(source_id,field_id)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE notebook_views (
      view_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('list','label')),
      source_id TEXT NOT NULL,
      name TEXT NOT NULL,
      shows TEXT NOT NULL CHECK(shows IN ('table','board','calendar')),
      by_field TEXT,
      sort TEXT,
      filters TEXT NOT NULL,
      widths TEXT NOT NULL,
      place TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_notebook_views_source ON notebook_views(source_id,place)');
    tx.run(`CREATE TABLE notebook_links (
      number INTEGER PRIMARY KEY,
      field_id TEXT NOT NULL REFERENCES notebook_fields(field_id),
      page_id TEXT NOT NULL REFERENCES notebook_pages(page_id),
      to_kind TEXT NOT NULL,
      to_id TEXT NOT NULL,
      to_part TEXT NOT NULL,
      since INTEGER NOT NULL,
      UNIQUE(field_id,page_id,to_kind,to_id,to_part)
    )`);
    tx.run('CREATE INDEX idx_notebook_links_page ON notebook_links(page_id)');
    tx.run('CREATE INDEX idx_notebook_links_to ON notebook_links(to_kind,to_id,field_id)');
    tx.run('CREATE INDEX idx_notebook_pages_of_label ON notebook_pages(label_id,made_at)');
    // The tree leaves these pages out, and there can be very many of them.
    tx.run(`ALTER TABLE notebook_pages ADD COLUMN
      in_list INTEGER NOT NULL DEFAULT 0 CHECK(in_list IN (0,1))`);
    tx.run('DROP INDEX idx_notebook_pages_label');
    tx.run(`CREATE INDEX idx_notebook_pages_at_top ON notebook_pages(label_id)
      WHERE parent_id IS NULL AND in_list=0`);
    tx.run(`CREATE TABLE notebook_changes_made (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      number INTEGER NOT NULL
    )`);
    tx.run('INSERT INTO notebook_changes_made(singleton,number) VALUES (1,0)');
    // The list of a label starts with its facts as columns and with one table.
    const labels = data!.all<{ label_id: string; facts: string }>(
      'SELECT label_id,facts FROM notebook_labels',
    );
    for (const { label_id, facts } of labels) {
      for (const [at, field_id] of (JSON.parse(facts) as string[]).entries())
        tx.run(`INSERT INTO notebook_columns(source_id,field_id,place)
          VALUES ('${label_id}','${field_id}','a${DIGITS[at] ?? 'z'}')`);
      tx.run(`INSERT INTO notebook_views
          (view_id,source_kind,source_id,name,shows,filters,widths,place)
        VALUES ('${randomUUID()}','label','${label_id}','Table','table','[]','{}','a0')`);
    }
  },
};
