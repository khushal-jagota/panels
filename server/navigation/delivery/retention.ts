import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { DELIVERY } from './configuration.ts';

interface RetentionState {
  epoch: string;
  lastRevision: number;
  count: number;
  size: number;
}

/** Tracks journal count and bytes incrementally so idle 30s ticks avoid scanning 64 MiB under a write lock. */
export class RetentionTracker {
  private state: RetentionState | null = null;

  needsPrune(sql: ReadSql): boolean {
    const current = sql.get<{ epoch: string; revision: number }>(
      'SELECT epoch,revision FROM navigation_meta WHERE singleton=1',
    );
    if (!current) return true;
    if (!this.state || this.state.epoch !== current.epoch) {
      const totals = sql.get<{ count: number; size: number; max_rev: number | null }>(
        'SELECT COUNT(*) AS count,COALESCE(SUM(length(CAST(body AS BLOB))),0) AS size,MAX(revision) AS max_rev FROM navigation_journal',
      )!;
      this.state = {
        epoch: current.epoch,
        lastRevision: totals.max_rev ?? current.revision,
        count: totals.count,
        size: totals.size,
      };
    } else {
      const delta = sql.get<{ count: number; size: number; max_rev: number | null }>(
        'SELECT COUNT(*) AS count,COALESCE(SUM(length(CAST(body AS BLOB))),0) AS size,MAX(revision) AS max_rev FROM navigation_journal WHERE revision>?',
        [this.state.lastRevision],
      )!;
      if (delta.count > 0) {
        this.state.count += delta.count;
        this.state.size += delta.size;
        this.state.lastRevision = delta.max_rev ?? this.state.lastRevision;
      }
    }
    return (
      this.state.count > DELIVERY.retainedBatchCount || this.state.size > DELIVERY.retainedBytes
    );
  }

  prune(tx: TransactionSql): number {
    this.state = null;
    return prune(tx);
  }
}

export function prune(tx: TransactionSql): number {
  const current = tx.get<{ epoch: string; revision: number }>(
    'SELECT epoch,revision FROM navigation_meta WHERE singleton=1',
  );
  if (!current) throw new Error('navigation metadata is absent');
  const stored = tx.get<{ epoch: string; floor_revision: number }>(
    'SELECT epoch,floor_revision FROM navigation_delivery_retention WHERE singleton=1',
  );
  let floor = stored?.epoch === current.epoch ? Number(stored.floor_revision) : 0;
  const sizes = tx.get<{ count: number; size: number }>(
    'SELECT COUNT(*) AS count,COALESCE(SUM(length(CAST(body AS BLOB))),0) AS size FROM navigation_journal',
  )!;
  let { count, size } = sizes;
  let removed = 0;
  while (count > DELIVERY.retainedBatchCount || size > DELIVERY.retainedBytes) {
    const entries = tx.all<{ revision: number; bytes: number }>(
      'SELECT revision,length(CAST(body AS BLOB)) AS bytes FROM navigation_journal WHERE revision>? ORDER BY revision LIMIT 256',
      [floor],
    );
    if (!entries.length) break;
    for (const entry of entries) {
      floor = entry.revision;
      count -= 1;
      size -= entry.bytes;
      removed += 1;
      if (count <= DELIVERY.retainedBatchCount && size <= DELIVERY.retainedBytes) break;
    }
    tx.run('DELETE FROM navigation_journal WHERE revision<=?', [floor]);
  }
  if (!count) floor = Math.max(floor, current.revision);
  tx.run(
    'INSERT INTO navigation_delivery_retention(singleton,epoch,floor_revision) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET epoch=excluded.epoch,floor_revision=excluded.floor_revision',
    [current.epoch, floor],
  );
  return removed;
}
