/** Adapted from T3 Code 75e4ceb96489a2fe92c710c79dbea59778cccfd1.
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: ./T3-LICENSE.
 */
import type { UsageBucket, UsageDay, UsageResolution, UsageTokenTotals } from './contracts.ts';
import { timezone } from './timeZone.ts';

import { type UsageRecord } from './usageTranscripts.ts';
import { priceUsageAndCacheSavings, type RateTable } from './usagePricing.ts';

const QUARTER_HOUR_MS = 15 * 60 * 1000;

function makeDayFormatter(timeZone: string): (timestampMs: number) => string {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const cache = new Map<number, string>();
  return (timestampMs) => {
    const slot = Math.floor(timestampMs / QUARTER_HOUR_MS);
    const cached = cache.get(slot);
    if (cached !== undefined) return cached;
    const parts = format.formatToParts(new Date(timestampMs));
    const value = (type: string) => parts.find((part) => part.type === type)!.value;
    const day = `${value('year').padStart(4, '0')}-${value('month')}-${value('day')}`;
    cache.set(slot, day);
    return day;
  };
}

const HOUR_MS = 60 * 60 * 1000;

export function isoTimestamp(timestampMs: number): string {
  return new Date(Math.floor(timestampMs)).toISOString();
}

interface MutableTotals {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

interface MutableBucket {
  totals: MutableTotals;
  costUsd: number;
  cacheSavingsUsd: number;
  records: number;
  unpricedRecords: number;
  providerReportedRecords: number;
  sessions: Set<string>;
}

export interface AggregateOptions {
  readonly timeZone: string;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly rates: RateTable;
  readonly priceOverrides?: RateTable;
  readonly resolution?: UsageResolution;
  readonly sinceTimeMs?: number;
  readonly untilTimeMs?: number;
}

export interface AggregateResult {
  readonly buckets: readonly UsageBucket[];
  readonly duplicatesDropped: number;
  readonly outOfWindow: number;
}

/**
 * Claude Code copies records forward into resumed or forked sessions, so the same dedupeKey
 * appears across transcripts and de-duplication must be global.
 */
export class UsageAggregator {
  readonly #buckets = new Map<string, MutableBucket>();
  readonly #seen = new Set<string>();
  readonly #toDay: (timestampMs: number) => string;
  readonly #hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null;
  readonly #options: AggregateOptions;
  #duplicatesDropped = 0;
  #outOfWindow = 0;

  constructor(options: AggregateOptions) {
    this.#options = options;
    this.#toDay = makeDayFormatter(options.timeZone);
    if (options.resolution === 'hour') {
      if (options.sinceTimeMs === undefined || options.untilTimeMs === undefined) {
        throw new Error('Hourly usage aggregation requires exact time bounds');
      }
      this.#hourlyWindow = {
        sinceTimeMs: options.sinceTimeMs,
        untilTimeMs: options.untilTimeMs,
      };
    } else {
      this.#hourlyWindow = null;
    }
  }

  add(record: UsageRecord): boolean {
    if (record.dedupeKey !== null) {
      if (this.#seen.has(record.dedupeKey)) {
        this.#duplicatesDropped += 1;
        return false;
      }
      this.#seen.add(record.dedupeKey);
    }

    if (
      this.#hourlyWindow !== null &&
      (record.timestampMs < this.#hourlyWindow.sinceTimeMs ||
        record.timestampMs >= this.#hourlyWindow.untilTimeMs)
    ) {
      this.#outOfWindow += 1;
      return false;
    }

    const day = this.#toDay(record.timestampMs);
    if (
      this.#hourlyWindow === null &&
      (day < this.#options.sinceDay || day > this.#options.untilDay)
    ) {
      this.#outOfWindow += 1;
      return false;
    }

    const hourStart =
      this.#hourlyWindow === null
        ? ''
        : isoTimestamp(
            this.#hourlyWindow.sinceTimeMs +
              Math.floor((record.timestampMs - this.#hourlyWindow.sinceTimeMs) / HOUR_MS) * HOUR_MS,
          );
    const key = `${day}\u0000${hourStart}\u0000${record.provider}\u0000${record.model}`;
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        totals: {
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        costUsd: 0,
        cacheSavingsUsd: 0,
        records: 0,
        unpricedRecords: 0,
        providerReportedRecords: 0,
        sessions: new Set<string>(),
      };
      this.#buckets.set(key, bucket);
    }

    const pricingModel = record.pricing_model ?? record.model;
    const priced = priceUsageAndCacheSavings(
      this.#options.rates,
      pricingModel,
      record.totals,
      record.reportedCostUsd,
      this.#options.priceOverrides,
      record.cacheCreation1hTokens ?? 0,
    );

    bucket.totals.uncachedInputTokens += record.totals.uncachedInputTokens;
    bucket.totals.cachedInputTokens += record.totals.cachedInputTokens;
    bucket.totals.cacheCreationTokens += record.totals.cacheCreationTokens;
    bucket.totals.outputTokens += record.totals.outputTokens;
    bucket.totals.reasoningTokens += record.totals.reasoningTokens;
    bucket.costUsd += priced.costUsd;
    bucket.cacheSavingsUsd += priced.cacheSavingsUsd;
    bucket.records += 1;
    if (priced.costSource === 'unpriced') bucket.unpricedRecords += 1;
    if (priced.costSource === 'providerReported') bucket.providerReportedRecords += 1;
    if (record.sessionId.length > 0) bucket.sessions.add(record.sessionId);
    return true;
  }

  finish(): AggregateResult {
    const buckets: UsageBucket[] = [];
    for (const [key, bucket] of this.#buckets) {
      const [day = '', hourStart = '', provider = '', model = ''] = key.split('\u0000');
      buckets.push({
        day: day as UsageDay,
        ...(hourStart === '' ? {} : { hourStart }),
        provider: provider as UsageBucket['provider'],
        model,
        totals: bucket.totals,
        costUsd: bucket.costUsd,
        cacheSavingsUsd: bucket.cacheSavingsUsd,
        costSource: resolveCostSource(bucket),
        records: bucket.records,
        unpricedRecords: bucket.unpricedRecords,
        sessions: bucket.sessions.size,
      });
    }
    buckets.sort(
      (a, b) =>
        textOrder(a.day, b.day) ||
        textOrder(a.hourStart ?? '', b.hourStart ?? '') ||
        textOrder(a.provider, b.provider) ||
        textOrder(a.model, b.model),
    );

    return {
      buckets,
      duplicatesDropped: this.#duplicatesDropped,
      outOfWindow: this.#outOfWindow,
    };
  }
}

function textOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveCostSource(bucket: MutableBucket): UsageBucket['costSource'] {
  if (bucket.unpricedRecords === bucket.records) return 'unpriced';
  if (bucket.providerReportedRecords === bucket.records) return 'providerReported';
  return 'modelPriced';
}
