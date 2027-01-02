import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import { application_schema_seed } from '../core/database/admission.ts';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import {
  JOURNAL_COMPACTION_SCHEMA,
  JOURNAL_SCHEMA,
} from '../executor/machine/storage/journal_schema.ts';
import { RetentionTracker } from './delivery/retention.ts';
import { reorderGroup } from './views/ordered.ts';
import { binaryCompare, sortKey } from './views/ordering.ts';

describe('navigation engine and executor journal performance optimizations', () => {
  test('binaryCompare matches Buffer.compare across ASCII and UTF-8 strings', () => {
    const samples = ['', 'a', 'ab', 'abc', 'b', 'Z', '0', 't_001', 't_002', 'ä', 'ö', '雪', '😀'];
    for (const left of samples) {
      for (const right of samples) {
        expect(Math.sign(binaryCompare(left, right))).toBe(
          Math.sign(Buffer.compare(Buffer.from(left), Buffer.from(right))),
        );
      }
    }
  });

  test('moveMember shorter-side shift keeps gapless positions and exact sort order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'panels-nav-ordered-'));
    const db = createDatabaseFromSeed(join(dir, 'test.sqlite'), application_schema_seed, () => {});
    try {
      const group = ['section:test', 'default', 'en-US'] as const;
      db.write((tx) => {
        for (let i = 0; i < 40; i++) {
          const id = `t_${String(i).padStart(3, '0')}`;
          tx.run('INSERT INTO navigation_view_ordered VALUES(?,?,?,?,?,?,?,?,?)', [
            ...group,
            i,
            'ticket',
            id,
            i * 10,
            sortKey(id, 'binary'),
            sortKey(id, 'binary'),
          ]);
        }
        // Move item near the end (pos 38) to the very front (rank -5) -> split shift is much cheaper
        reorderGroup(
          tx,
          group,
          new Map([
            [
              'ticket:t_038',
              {
                kind: 'ticket',
                id: 't_038',
                row: {
                  section_key: group[0],
                  profile: group[1],
                  locale: group[2],
                  kind: 'ticket',
                  id: 't_038',
                  rank: -5,
                  title_key: sortKey('t_038', 'binary'),
                  id_key: sortKey('t_038', 'binary'),
                },
              },
            ],
          ]),
        );
        // Move item near the front (pos 1) to the very end (rank 9999) -> split shift is much cheaper
        reorderGroup(
          tx,
          group,
          new Map([
            [
              'ticket:t_001',
              {
                kind: 'ticket',
                id: 't_001',
                row: {
                  section_key: group[0],
                  profile: group[1],
                  locale: group[2],
                  kind: 'ticket',
                  id: 't_001',
                  rank: 9999,
                  title_key: sortKey('t_001', 'binary'),
                  id_key: sortKey('t_001', 'binary'),
                },
              },
            ],
          ]),
        );
      });
      const rows = db.read((sql) =>
        sql.all<{ position: number; id: string; rank: number }>(
          'SELECT position,id,rank FROM navigation_view_ordered WHERE section_key=? ORDER BY position',
          [group[0]],
        ),
      );
      expect(rows).toHaveLength(40);
      expect(rows[0]!.id).toBe('t_038');
      expect(rows[rows.length - 1]!.id).toBe('t_001');
      // Positions remain strictly gapless and ranks strictly ascending
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i]!.position).toBe(rows[i - 1]!.position + 1);
        expect(rows[i]!.rank).toBeGreaterThanOrEqual(rows[i - 1]!.rank);
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('RetentionTracker checks journal bounds incrementally without write lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'panels-nav-retention-'));
    const db = createDatabaseFromSeed(join(dir, 'test.sqlite'), application_schema_seed, () => {});
    try {
      db.write((tx) => {
        tx.run(
          "INSERT OR REPLACE INTO navigation_meta(singleton,epoch,revision,schema_version,scope) VALUES(1,'e1',2,1,'test')",
        );
        tx.run("INSERT INTO navigation_journal(revision,body) VALUES(1,'{}'),(2,'{}')");
      });
      const tracker = new RetentionTracker();
      expect(db.read((sql) => tracker.needsPrune(sql))).toBe(false);
      db.write((tx) => {
        tx.run("INSERT INTO navigation_journal(revision,body) VALUES(3,'{}')");
        tx.run('UPDATE navigation_meta SET revision=3 WHERE singleton=1');
      });
      expect(db.read((sql) => tracker.needsPrune(sql))).toBe(false);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executor command journal indexes cover MAX(command_sequence), recorded, and unpublished queries', () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      for (const stmt of [...JOURNAL_SCHEMA, ...JOURNAL_COMPACTION_SCHEMA]) sqlite.exec(stmt);
      const plan = (query: string) =>
        (sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as Array<{ detail: string }>)
          .map((row) => row.detail)
          .join(' | ');
      expect(plan('SELECT COALESCE(MAX(command_sequence),0) FROM commands')).toContain(
        'commands_sequence',
      );
      expect(plan("SELECT command_id FROM commands WHERE phase='recorded'")).toContain(
        'commands_recorded',
      );
      expect(
        plan(
          "SELECT command_id FROM commands WHERE phase='finished' AND outputs_published=0 ORDER BY recorded_at_ms",
        ),
      ).toContain('commands_unpublished');
    } finally {
      sqlite.close();
    }
  });
});
