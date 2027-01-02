import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, createDatabaseFromSeed } from '../core/database/index.ts';
import { register_test_root } from '../core/test_paths.ts';

describe('ts_20270319_connection_cards_and_stall_indexes', () => {
  it('routes pending connection card, running outcome, and open stall queries through partial indexes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conn-stall-idx-'));
    register_test_root(dir);
    const dbPath = join(dir, 'planner.db');
    const seed = JSON.parse(
      readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
    );
    createDatabaseFromSeed(dbPath, seed, () => {});
    const db = createDatabase(dbPath);
    try {
      db.read((sql) => {
        const plan = (query: string, params: readonly (string | number)[] = []) =>
          sql
            .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, [...params])
            .map((r) => r.detail)
            .join(' | ');

        expect(
          plan(
            "SELECT card_id,updated_at,body FROM connection_cards WHERE json_extract(body,'$.state')='pending' ORDER BY card_id",
          ),
        ).toContain('connection_cards_pending');

        expect(
          plan(
            "SELECT * FROM connection_cards WHERE conversation_id=? AND json_extract(body,'$.state')='pending' ORDER BY created_at,rowid",
            ['conv_1'],
          ),
        ).toContain('connection_cards_conversation_pending');

        expect(
          plan(
            "SELECT * FROM connection_cards WHERE json_extract(body,'$.card.outcome')='running'",
          ),
        ).toContain('connection_cards_running_outcome');

        expect(
          plan('SELECT * FROM stall_findings WHERE cleared_at_ms IS NULL ORDER BY finding_key'),
        ).toContain('stall_findings_open');
      });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
