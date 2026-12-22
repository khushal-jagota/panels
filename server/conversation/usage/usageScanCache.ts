/** Adapted from T3 Code 75e4ceb96489a2fe92c710c79dbea59778cccfd1.
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: ./T3-LICENSE.
 */
// @effect-diagnostics nodeBuiltinImport:off
import { path_is_within } from '../../core/path_containment.ts';
import { is_record } from '../../core/records.ts';

import type { UsageProviderKind } from './contracts.ts';

import { GUARD_LENGTH, type TranscriptParsePosition } from './usageTranscriptReader.ts';
import type { UsageRecord } from './usageTranscripts.ts';

// Raise this when parsing changes. Old entries would keep serving double-counted records forever.
const USAGE_SCAN_CACHE_VERSION = 5 as const;

export interface CachedFile {
  readonly size: number;
  readonly mtimeMs: number;
  readonly provider: UsageProviderKind;
  readonly records: readonly UsageRecord[];
  /**
   * Records from a trailing segment the writer had not newline-terminated at
   * parse time. Kept apart from `records` because an incremental parse
   * re-reads that segment and would otherwise double count it.
   */
  readonly tailRecords: readonly UsageRecord[];
  readonly position: TranscriptParsePosition;
  readonly fingerprint?: string;
}

export type ScanCache = Map<string, CachedFile>;

type SerializedRecord = readonly [
  timestampMs: number,
  modelIndex: number,
  sessionIndex: number,
  uncachedInputTokens: number,
  cachedInputTokens: number,
  cacheCreationTokens: number,
  outputTokens: number,
  reasoningTokens: number,
  dedupeKey: string | null,
  reportedCostUsd: number | null,
  cacheCreation1hTokens: number,
  metadata?: { serviceTier?: string | null; compactionCovered?: boolean; pricing_model?: string },
];

interface SerializedFile {
  readonly s: number;
  readonly m: number;
  readonly p: UsageProviderKind;
  readonly r: readonly SerializedRecord[];
  readonly t: readonly SerializedRecord[];
  readonly o: number;
  readonly gl: number;
  readonly gh: number;
  readonly cs: unknown;
  readonly f?: string;
}

interface SerializedCache {
  readonly version: number;
  readonly models: readonly string[];
  readonly sessions: readonly string[];
  readonly files: Readonly<Record<string, SerializedFile>>;
}

export function encodeScanCache(cache: ScanCache): SerializedCache {
  const models: string[] = [];
  const sessions: string[] = [];
  const modelIndex = new Map<string, number>();
  const sessionIndex = new Map<string, number>();

  const intern = (table: string[], index: Map<string, number>, value: string): number => {
    const existing = index.get(value);
    if (existing !== undefined) return existing;
    const next = table.length;
    table.push(value);
    index.set(value, next);
    return next;
  };

  const serializeRecord = (record: UsageRecord): SerializedRecord => [
    record.timestampMs,
    intern(models, modelIndex, record.model),
    intern(sessions, sessionIndex, record.sessionId),
    record.totals.uncachedInputTokens,
    record.totals.cachedInputTokens,
    record.totals.cacheCreationTokens,
    record.totals.outputTokens,
    record.totals.reasoningTokens,
    record.dedupeKey,
    record.reportedCostUsd,
    record.cacheCreation1hTokens ?? 0,
    {
      ...('serviceTier' in record ? { serviceTier: record.serviceTier } : {}),
      ...('compactionCovered' in record ? { compactionCovered: record.compactionCovered } : {}),
      ...(record.pricing_model === undefined ? {} : { pricing_model: record.pricing_model }),
    },
  ];

  const files: Record<string, SerializedFile> = {};
  for (const [path, entry] of cache) {
    files[path] = {
      s: entry.size,
      m: entry.mtimeMs,
      p: entry.provider,
      r: entry.records.map(serializeRecord),
      t: entry.tailRecords.map(serializeRecord),
      o: entry.position.resumeOffset,
      gl: entry.position.guardLength,
      gh: entry.position.guardHash,
      cs: entry.position.state,
      ...(entry.fingerprint === undefined ? {} : { f: entry.fingerprint }),
    };
  }

  return { version: USAGE_SCAN_CACHE_VERSION, models, sessions, files };
}

function isRecordArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function decodeScanCache(document: unknown): ScanCache {
  const cache: ScanCache = new Map();
  if (!is_record(document)) return cache;

  const root = document as Partial<SerializedCache>;
  if (root.version !== USAGE_SCAN_CACHE_VERSION) return cache;
  if (!isRecordArray(root.models) || !isRecordArray(root.sessions)) return cache;
  if (!is_record(root.files)) return cache;

  // The intern tables must be all strings: a numeric entry would pass the
  // undefined guard below, land in a record's model, and crash the aggregate
  // at lookupRate. A corrupt table rejects the whole cache.
  if (!root.models.every((value) => typeof value === 'string')) return cache;
  if (!root.sessions.every((value) => typeof value === 'string')) return cache;
  const models = root.models as readonly string[];
  const sessions = root.sessions as readonly string[];

  // Any corrupt row disqualifies the whole entry. Keeping the survivors
  // under the original (size, mtime) would read as a valid warm hit and the
  // file would never be re-parsed, silently losing the dropped rows' usage.
  const decodeRecords = (
    rows: readonly unknown[],
    provider: UsageProviderKind,
  ): UsageRecord[] | null => {
    const records: UsageRecord[] = [];
    for (const row of rows) {
      if (!isRecordArray(row) || row.length < 11) return null;
      const [
        timestampMs,
        modelIndex,
        sessionIndex,
        uncached,
        cached,
        cacheCreation,
        output,
        reasoning,
        dedupeKey,
        reportedCostUsd,
        cacheCreation1hTokens,
        metadata = {},
      ] = row as SerializedRecord;

      const model = typeof modelIndex === 'number' ? models[modelIndex] : undefined;
      if (
        !Number.isSafeInteger(cacheCreation1hTokens) ||
        cacheCreation1hTokens < 0 ||
        cacheCreation1hTokens > cacheCreation ||
        typeof timestampMs !== 'number' ||
        !Number.isFinite(timestampMs) ||
        model === undefined ||
        !Number.isFinite(uncached) ||
        !Number.isFinite(cached) ||
        !Number.isFinite(cacheCreation) ||
        !Number.isFinite(output) ||
        !Number.isFinite(reasoning)
      ) {
        return null;
      }

      if (
        !is_record(metadata) ||
        Object.keys(metadata).some(
          (key) => !['serviceTier', 'compactionCovered', 'pricing_model'].includes(key),
        ) ||
        ('serviceTier' in metadata &&
          metadata.serviceTier !== null &&
          typeof metadata.serviceTier !== 'string') ||
        ('compactionCovered' in metadata && typeof metadata.compactionCovered !== 'boolean') ||
        ('pricing_model' in metadata && typeof metadata.pricing_model !== 'string')
      )
        return null;
      records.push({
        ...(cacheCreation1hTokens ? { cacheCreation1hTokens } : {}),
        ...metadata,
        provider,
        timestampMs,
        model,
        sessionId: (typeof sessionIndex === 'number' ? sessions[sessionIndex] : undefined) ?? '',
        totals: {
          uncachedInputTokens: uncached,
          cachedInputTokens: cached,
          cacheCreationTokens: cacheCreation,
          outputTokens: output,
          reasoningTokens: reasoning,
        },
        reportedCostUsd: typeof reportedCostUsd === 'number' ? reportedCostUsd : null,
        dedupeKey: typeof dedupeKey === 'string' ? dedupeKey : null,
      });
    }
    return records;
  };

  for (const [path, raw] of Object.entries(root.files)) {
    if (!is_record(raw)) continue;
    const entry = raw as Partial<SerializedFile>;
    if (typeof entry.s !== 'number' || typeof entry.m !== 'number') continue;
    if (typeof entry.p !== 'string' || entry.p === '') continue;
    if (entry.f !== undefined && typeof entry.f !== 'string') continue;
    if (!isRecordArray(entry.r) || !isRecordArray(entry.t)) continue;
    // Position fields feed byte offsets and a Buffer allocation, so a value outside its real
    // range must reject the entry.
    if (
      typeof entry.o !== 'number' ||
      !Number.isSafeInteger(entry.o) ||
      entry.o < 0 ||
      typeof entry.gl !== 'number' ||
      !Number.isSafeInteger(entry.gl) ||
      entry.gl < 0 ||
      entry.gl > GUARD_LENGTH ||
      entry.gl > entry.o ||
      typeof entry.gh !== 'number' ||
      !Number.isFinite(entry.gh)
    ) {
      continue;
    }
    if (entry.cs !== null && !is_record(entry.cs)) continue;

    const provider: UsageProviderKind = entry.p;
    const records = decodeRecords(entry.r, provider);
    const tailRecords = decodeRecords(entry.t, provider);
    if (records === null || tailRecords === null) continue;

    cache.set(path, {
      size: entry.s,
      mtimeMs: entry.m,
      provider,
      records,
      tailRecords,
      position: {
        resumeOffset: entry.o,
        guardLength: entry.gl,
        guardHash: entry.gh,
        state: entry.cs,
      },
      ...(entry.f === undefined ? {} : { fingerprint: entry.f }),
    });
  }

  return cache;
}

export interface PruneOptions {
  readonly livePaths: ReadonlySet<string>;
  /** A provider whose directory failed to resolve in this pass must keep its warm entries. */
  readonly walkedRoots: readonly string[];
  readonly windowStartMs: number;
  readonly retentionCutoffMs: number;
}

/**
 * Absence from `livePaths` proves deletion only inside the walked window, so pruning everything
 * missed would evict 30-day entries on each 7-day view.
 */
export function pruneScanCache(cache: ScanCache, options: PruneOptions): number {
  let removed = 0;
  for (const [path, entry] of cache) {
    const agedOut = entry.mtimeMs < options.retentionCutoffMs;
    const underWalkedRoot = options.walkedRoots.some((root) => path_is_within(root, path));
    const deleted =
      underWalkedRoot && entry.mtimeMs >= options.windowStartMs && !options.livePaths.has(path);
    if (agedOut || deleted) {
      cache.delete(path);
      removed += 1;
    }
  }
  return removed;
}

/**
 * Pass one seen set across the line and tail batches, or a file's records deduplicate separately
 * and double count.
 */
export function dedupeWithinFile(
  records: readonly UsageRecord[],
  seen: Set<string> = new Set(),
): readonly UsageRecord[] {
  const kept: UsageRecord[] = [];
  for (const record of records) {
    if (record.dedupeKey !== null) {
      if (seen.has(record.dedupeKey)) continue;
      seen.add(record.dedupeKey);
    }
    kept.push(record);
  }
  return kept;
}
