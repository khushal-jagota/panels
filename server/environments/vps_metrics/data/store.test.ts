import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, test } from 'vitest';
import { metrics_config } from '../configuration.ts';
import { Store } from './store.ts';

function with_temp_store(fn: (dir: string, db_path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'vps-metrics-store-'));
  try {
    fn(dir, join(dir, 'metrics.sqlite3'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Store.prune_in_transaction budget eviction', () => {
  test('evicts oldest raw, minute, and coarse entries in timestamp order until within budget', () => {
    with_temp_store((_dir, db_path) => {
      const base = 1_800_000_000;
      const init_store = new Store(
        db_path,
        metrics_config({ metrics_payload_bytes: 100_000, process_payload_bytes: 100_000 }),
      );
      init_store.initialize();
      init_store.close();

      const db = new Database(db_path);
      const blob = Buffer.alloc(100, 65);
      // Insert interleaved timestamps across raw, minute, and coarse:
      // 1. coarse @ base - 500 (2 entities = 200 bytes) -> oldest
      // 2. minute @ base - 400 (3 entities = 300 bytes) -> 2nd oldest
      // 3. raw    @ base - 300 (150 bytes)              -> 3rd oldest
      // 4. coarse @ base - 200 (1 entity  = 100 bytes)  -> 4th oldest
      // 5. minute @ base - 100 (1 entity  = 100 bytes)  -> 5th oldest
      // 6. raw    @ base - 50  (150 bytes)              -> newest
      // Total metrics payload = 1000 bytes
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'coarse',
        base - 500,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'coarse',
        base - 500,
        'boot-a',
        'e2',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'minute',
        base - 400,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'minute',
        base - 400,
        'boot-a',
        'e2',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'minute',
        base - 400,
        'boot-a',
        'e3',
        blob,
        100,
      );
      db.prepare(
        'INSERT INTO samples(timestamp,boot,monotonic,payload,bytes) VALUES(?,?,?,?,?)',
      ).run(base - 300, 'boot-a', 1, 'x'.repeat(150), 150);
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'coarse',
        base - 200,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'minute',
        base - 100,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.prepare(
        'INSERT INTO samples(timestamp,boot,monotonic,payload,bytes) VALUES(?,?,?,?,?)',
      ).run(base - 50, 'boot-a', 2, 'x'.repeat(150), 150);
      db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('latest_bytes', '50');
      db.close();

      // Budget = 450 - latest_bytes(50) = 400 bytes.
      // Evicting items 1 (200), 2 (300), 3 (150) leaves 350 bytes <= 400 bytes.
      const store = new Store(db_path, metrics_config({ metrics_payload_bytes: 450 }));
      store.initialize();
      store.prune(base);
      store.close();

      const verify = new Database(db_path, { readonly: true });
      const remaining_samples = verify
        .prepare('SELECT timestamp FROM samples ORDER BY timestamp')
        .all() as { timestamp: number }[];
      const remaining_aggs = verify
        .prepare('SELECT resolution, bucket, entity FROM aggregates ORDER BY bucket, resolution')
        .all() as { resolution: string; bucket: number; entity: string }[];
      const total = verify
        .prepare("SELECT bytes FROM payload_totals WHERE kind='metrics'")
        .get() as { bytes: number };
      const evicted = verify
        .prepare("SELECT value FROM metadata WHERE key='metrics_budget_evicted'")
        .get() as { value: string } | undefined;
      verify.close();

      expect(remaining_samples.map((r) => r.timestamp)).toEqual([base - 50]);
      expect(remaining_aggs).toEqual([
        { resolution: 'coarse', bucket: base - 200, entity: 'e1' },
        { resolution: 'minute', bucket: base - 100, entity: 'e1' },
      ]);
      expect(total.bytes).toBe(350);
      expect(evicted?.value).toBe('true');
    });
  });

  test('breaks equal-timestamp ties deterministically and handles zero budget cleanly', () => {
    with_temp_store((_dir, db_path) => {
      const base = 1_800_000_000;
      const init_store = new Store(db_path, metrics_config());
      init_store.initialize();
      init_store.close();

      const db = new Database(db_path);
      const blob = Buffer.alloc(100, 65);
      const ts = base - 100;
      db.prepare(
        'INSERT INTO samples(timestamp,boot,monotonic,payload,bytes) VALUES(?,?,?,?,?)',
      ).run(ts, 'boot-a', 1, 'x'.repeat(100), 100);
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'minute',
        ts,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.prepare('INSERT INTO aggregates VALUES(?,?,?,?,?,?)').run(
        'coarse',
        ts,
        'boot-a',
        'e1',
        blob,
        100,
      );
      db.close();

      // Budget = 200: must evict 100 bytes -> raw is chosen first on tie.
      const store1 = new Store(db_path, metrics_config({ metrics_payload_bytes: 200 }));
      store1.initialize();
      store1.prune(base);
      store1.close();

      const check1 = new Database(db_path, { readonly: true });
      expect((check1.prepare('SELECT COUNT(*) c FROM samples').get() as { c: number }).c).toBe(0);
      expect(
        (
          check1.prepare('SELECT resolution FROM aggregates ORDER BY resolution').all() as {
            resolution: string;
          }[]
        ).map((r) => r.resolution),
      ).toEqual(['coarse', 'minute']);
      check1.close();

      // Effective budget = max(0, 1 - latest_bytes(10)) = 0: must evict everything cleanly without looping.
      const set_latest = new Database(db_path);
      set_latest.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('latest_bytes', '10');
      set_latest.close();
      const store2 = new Store(db_path, metrics_config({ metrics_payload_bytes: 1 }));
      store2.initialize();
      store2.prune(base);
      store2.close();

      const check2 = new Database(db_path, { readonly: true });
      expect((check2.prepare('SELECT COUNT(*) c FROM aggregates').get() as { c: number }).c).toBe(
        0,
      );
      expect(
        (
          check2.prepare("SELECT bytes FROM payload_totals WHERE kind='metrics'").get() as {
            bytes: number;
          }
        ).bytes,
      ).toBe(0);
      check2.close();
    });
  });

  test('evicts oldest snapshots by timestamp and seq until within process budget', () => {
    with_temp_store((_dir, db_path) => {
      const base = 1_800_000_000;
      const init_store = new Store(db_path, metrics_config());
      init_store.initialize();
      init_store.close();

      const db = new Database(db_path);
      for (const [seq, ts] of [
        [1, base - 30],
        [2, base - 20],
        [3, base - 20],
        [4, base - 10],
      ] as const) {
        db.prepare('INSERT INTO snapshots VALUES(?,?,?,?)').run(seq, ts, 's'.repeat(100), 100);
      }
      db.close();

      const store = new Store(db_path, metrics_config({ process_payload_bytes: 200 }));
      store.initialize();
      store.prune(base);
      store.close();

      const verify = new Database(db_path, { readonly: true });
      const seqs = (
        verify.prepare('SELECT seq FROM snapshots ORDER BY seq').all() as { seq: number }[]
      ).map((r) => r.seq);
      const evicted = verify
        .prepare("SELECT value FROM metadata WHERE key='process_budget_evicted'")
        .get() as { value: string } | undefined;
      verify.close();

      expect(seqs).toEqual([3, 4]);
      expect(evicted?.value).toBe('true');
    });
  });
});
