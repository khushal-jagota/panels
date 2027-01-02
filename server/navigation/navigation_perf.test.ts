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
import { ScopedDelivery } from './delivery/runtime.ts';
import type { CurrentAuthority, CurrentViewSnapshot, ViewRequest } from '../shared/navigation.ts';
import type { LiveFrame, LiveSink } from '../live_updates/contracts.ts';
import { SCHEMA_VERSION, type NavigationAuthority } from './contracts.ts';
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

  test('ScopedDelivery reads present coverage for cache key and never serves a snapshot older than a stream', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panels-nav-cache-rev-'));
    const db = createDatabaseFromSeed(join(dir, 'test.sqlite'), application_schema_seed, () => {});
    const delivery = new ScopedDelivery(db);
    try {
      db.write((tx) => {
        tx.run(
          "INSERT OR REPLACE INTO navigation_meta(singleton,epoch,revision,schema_version,scope) VALUES(1,'e1',10,?,'test')",
          [SCHEMA_VERSION],
        );
      });
      const authority: NavigationAuthority = {
        validate: () => {},
        watch: () => () => {},
      } as unknown as NavigationAuthority;
      const token = { permit: { installation_id: 'inst-1' } } as unknown as CurrentAuthority;
      const makeSink = () => {
        const frames: LiveFrame[] = [];
        const sink: LiveSink = {
          write: (frame) => {
            if (frame) frames.push(frame);
            return true;
          },
          drain: async () => {},
          end: () => {},
          on_closed: () => {},
        };
        return { sink, frames };
      };
      const makeRequest = (offset: number): ViewRequest =>
        ({
          profile: 'default',
          locale: 'en-US',
          windows: [
            {
              window_id: `w_${offset}`,
              section: 'active_tickets',
              owner: { kind: 'chief' },
              offset,
              limit: 10,
            },
          ],
        }) as unknown as ViewRequest;
      const makeSnapshot = (rev: number, windowId: string): CurrentViewSnapshot =>
        ({
          event: 'snapshot',
          mode: 'full',
          coverage: {
            scope: 'test',
            schema_version: SCHEMA_VERSION,
            semantics: 'v1',
            epoch: 'e1',
            revision: String(rev),
          },
          content_version: `v-${rev}-${windowId}`,
          content: {
            records: [],
            windows: [{ window_id: windowId, items: [], total: 0 }],
            counts: {},
            working_tickets: [],
          },
        }) as unknown as CurrentViewSnapshot;

      // Stream A opens at rev 10 for window 0 -> caches rev 10 for window 0.
      const sinkA = makeSink();
      const req0 = makeRequest(0);
      const streamA = delivery.open(sinkA.sink, authority, token, req0, () =>
        makeSnapshot(10, 'w_0'),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(JSON.parse(sinkA.frames[0]!.data).coverage.revision).toBe('10');

      // Commit advances DB to rev 11 WITHOUT running poll().
      db.write((tx) => {
        tx.run('UPDATE navigation_meta SET revision=11 WHERE singleton=1');
      });

      // Stream B opens at rev 11 for window 1, then rescopes to window 0 (previously cached at rev 10).
      const sinkB = makeSink();
      const req1 = makeRequest(1);
      const streamB = delivery.open(sinkB.sink, authority, token, req1, () =>
        makeSnapshot(11, 'w_1'),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(JSON.parse(sinkB.frames[0]!.data).coverage.revision).toBe('11');

      let freshCalls = 0;
      streamB.rescope(req0, () => {
        freshCalls += 1;
        return makeSnapshot(11, 'w_0');
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(freshCalls).toBe(1);
      const rescopeFrame = JSON.parse(sinkB.frames[sinkB.frames.length - 1]!.data);
      expect(rescopeFrame.event).toBe('rescope');
      expect(rescopeFrame.coverage.revision).toBe('11');

      streamA.close();
      streamB.close();
    } finally {
      delivery.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('ScopedDelivery bounds cached snapshots when scrolling across many windows without a revision change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panels-nav-cache-cap-'));
    const db = createDatabaseFromSeed(join(dir, 'test.sqlite'), application_schema_seed, () => {});
    const delivery = new ScopedDelivery(db);
    try {
      db.write((tx) => {
        tx.run(
          "INSERT OR REPLACE INTO navigation_meta(singleton,epoch,revision,schema_version,scope) VALUES(1,'e1',1,?,'test')",
          [SCHEMA_VERSION],
        );
      });
      const authority: NavigationAuthority = {
        validate: () => {},
        watch: () => () => {},
      } as unknown as NavigationAuthority;
      const token = { permit: { installation_id: 'inst-1' } } as unknown as CurrentAuthority;
      const sink: LiveSink = {
        write: () => true,
        drain: async () => {},
        end: () => {},
        on_closed: () => {},
      };
      const makeRequest = (offset: number): ViewRequest =>
        ({
          profile: 'default',
          locale: 'en-US',
          windows: [
            {
              window_id: `w_${offset}`,
              section: 'active_tickets',
              owner: { kind: 'chief' },
              offset,
              limit: 10,
            },
          ],
        }) as unknown as ViewRequest;
      const makeSnapshot = (windowId: string): CurrentViewSnapshot =>
        ({
          event: 'snapshot',
          mode: 'full',
          coverage: {
            scope: 'test',
            schema_version: SCHEMA_VERSION,
            semantics: 'v1',
            epoch: 'e1',
            revision: '1',
          },
          content_version: `v-1-${windowId}`,
          content: {
            records: [],
            windows: [{ window_id: windowId, items: [], total: 0 }],
            counts: {},
            working_tickets: [],
          },
        }) as unknown as CurrentViewSnapshot;

      let readsForWindow0 = 0;
      const req0 = makeRequest(0);
      const stream = delivery.open(sink, authority, token, req0, () => {
        readsForWindow0 += 1;
        return makeSnapshot('w_0');
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(readsForWindow0).toBe(1);

      // Scroll through 20 distinct windows at the same revision to exceed the 16-entry cache cap.
      for (let i = 1; i <= 20; i++) {
        stream.rescope(makeRequest(i), () => makeSnapshot(`w_${i}`));
        await new Promise((r) => setTimeout(r, 5));
      }

      // Window 0 was evicted by the cap, so returning to it must read fresh rather than hit an unbounded cache.
      stream.rescope(req0, () => {
        readsForWindow0 += 1;
        return makeSnapshot('w_0');
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(readsForWindow0).toBe(2);

      stream.close();
    } finally {
      delivery.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
