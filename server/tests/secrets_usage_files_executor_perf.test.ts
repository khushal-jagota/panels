import { describe, expect, it } from 'vitest';
import { clean_record, clean_text, REMOVED } from '../memory/secrets.ts';
import { UsageAggregator } from '../conversation/usage/usageAggregation.ts';
import { cacheSavingsUsd, priceUsage, type RateTable } from '../conversation/usage/usagePricing.ts';

describe('secrets DFA and usage aggregation cache', () => {
  it('redacts overlapping and multi-provider secret keywords identically to linear scan', () => {
    const ghp = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const sk = 'sk-ant-api03-' + 'a'.repeat(93) + 'AA';
    const mixed = `prefix ${ghp} middle ${sk} suffix`;
    const cleaned = clean_text(mixed);
    expect(cleaned).not.toContain(ghp);
    expect(cleaned).not.toContain(sk);
    expect(cleaned).toContain(REMOVED);

    const record = clean_record({
      safe: 'normal description text',
      nested: [{ note: `token ${ghp}` }],
    }) as { safe: string; nested: { note: string }[] };
    expect(record.safe).toBe('normal description text');
    expect(record.nested[0]!.note).not.toContain(ghp);
  });

  it('aggregates usage across DST boundaries with cached day formatting and rate lookups', () => {
    const rates: RateTable = new Map([
      [
        'claude-sonnet-4-5',
        {
          inputCostPerToken: 3e-6,
          cacheReadCostPerToken: 3e-7,
          cacheCreationCostPerToken: 3.75e-6,
          outputCostPerToken: 15e-6,
          longContextSteps: [],
        },
      ],
    ]);
    const agg = new UsageAggregator({
      timeZone: 'America/Los_Angeles',
      sinceDay: '2026-11-01',
      untilDay: '2026-11-02',
      rates,
    });
    const totals = {
      uncachedInputTokens: 1000,
      cachedInputTokens: 5000,
      cacheCreationTokens: 200,
      outputTokens: 300,
      reasoningTokens: 0,
    };
    // 2026-11-01T06:55:00Z is 2026-10-31 23:55 PDT (out of window)
    expect(
      agg.add({
        provider: 'claude',
        timestampMs: Date.UTC(2026, 10, 1, 6, 55, 0),
        model: 'anthropic/claude-sonnet-4-5:thinking',
        sessionId: 's1',
        totals,
        reportedCostUsd: null,
        dedupeKey: null,
      }),
    ).toBe(false);
    // 2026-11-01T07:05:00Z is 2026-11-01 00:05 PDT (in window)
    expect(
      agg.add({
        provider: 'claude',
        timestampMs: Date.UTC(2026, 10, 1, 7, 5, 0),
        model: 'anthropic/claude-sonnet-4-5:thinking',
        sessionId: 's1',
        totals,
        reportedCostUsd: null,
        dedupeKey: null,
      }),
    ).toBe(true);
    // 2026-11-02T08:05:00Z is 2026-11-02 00:05 PST (after DST fallback)
    expect(
      agg.add({
        provider: 'claude',
        timestampMs: Date.UTC(2026, 10, 2, 8, 5, 0),
        model: 'anthropic/claude-sonnet-4-5:thinking',
        sessionId: 's2',
        totals,
        reportedCostUsd: null,
        dedupeKey: null,
      }),
    ).toBe(true);

    const res = agg.finish();
    expect(res.outOfWindow).toBe(1);
    expect(res.buckets).toHaveLength(2);
    const expectedPrice = priceUsage(rates, 'anthropic/claude-sonnet-4-5:thinking', totals, null);
    const expectedSavings = cacheSavingsUsd(rates, 'anthropic/claude-sonnet-4-5:thinking', totals);
    for (const bucket of res.buckets) {
      expect(bucket.costUsd).toBeCloseTo(expectedPrice.costUsd, 10);
      expect(bucket.cacheSavingsUsd).toBeCloseTo(expectedSavings, 10);
    }
  });
});
