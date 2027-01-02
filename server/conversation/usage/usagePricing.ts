/** Adapted from T3 Code 75e4ceb96489a2fe92c710c79dbea59778cccfd1.
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: ./T3-LICENSE.
 */
import { isDeepStrictEqual } from 'node:util';
import type { UsageCostSource, UsageModelPriceOverride, UsageTokenTotals } from './contracts.ts';
import { is_record } from '../../core/records.ts';

interface TokenPrices {
  readonly inputCostPerToken: number;
  readonly outputCostPerToken: number;
  readonly cacheReadCostPerToken: number;
  readonly cacheCreationCostPerToken: number;
  readonly cacheCreation1hCostPerToken?: number;
}

/**
 * Long-context rates apply per request, using its complete prompt token count; other service
 * tiers keep the base rate.
 */
interface LongContextStep {
  readonly aboveTokens: number;
  readonly prices: Partial<TokenPrices>;
}

export interface ModelRate extends TokenPrices {
  /** Lowest step first. */
  readonly longContextSteps: readonly LongContextStep[];
}

export type RateTable = ReadonlyMap<string, ModelRate>;

const PRICE_FIELDS: Readonly<Record<string, keyof TokenPrices>> = {
  input_cost_per_token: 'inputCostPerToken',
  output_cost_per_token: 'outputCostPerToken',
  cache_read_input_token_cost: 'cacheReadCostPerToken',
  cache_creation_input_token_cost: 'cacheCreationCostPerToken',
  cache_creation_input_token_cost_above_1hr: 'cacheCreation1hCostPerToken',
};
const LONG_CONTEXT_FIELD = /^(.+)_above_(\d+)k_tokens$/;

export function createOverrideRateTable(
  overrides: Readonly<Record<string, UsageModelPriceOverride>>,
): RateTable {
  return new Map(
    Object.entries(overrides).map(([model, prices]) => [
      model.trim(),
      {
        inputCostPerToken: prices.inputCostPerMillionTokens / 1_000_000,
        outputCostPerToken: prices.outputCostPerMillionTokens / 1_000_000,
        cacheReadCostPerToken:
          (prices.cacheReadCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000,
        cacheCreationCostPerToken:
          (prices.cacheWriteCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000,
        longContextSteps: [],
      },
    ]),
  );
}

interface LiteLlmEntry {
  readonly input_cost_per_token?: unknown;
  readonly output_cost_per_token?: unknown;
  readonly cache_read_input_token_cost?: unknown;
  readonly cache_creation_input_token_cost?: unknown;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseLongContextSteps(entry: Record<string, unknown>): LongContextStep[] {
  const steps = new Map<number, Partial<Record<keyof TokenPrices, number>>>();
  for (const [field, raw] of Object.entries(entry)) {
    const [, priceField = '', thousands] = LONG_CONTEXT_FIELD.exec(field) ?? [];
    const priceKey = PRICE_FIELDS[priceField];
    const price = finiteNumber(raw);
    if (priceKey === undefined || price === null) continue;
    const aboveTokens = Number(thousands) * 1_000;
    steps.set(aboveTokens, { ...steps.get(aboveTokens), [priceKey]: price });
  }
  return [...steps]
    .map(([aboveTokens, prices]) => ({ aboveTokens, prices }))
    .sort((a, b) => a.aboveTokens - b.aboveTokens);
}

/**
 * Entries lacking an input or output rate are dropped, because a half-priced model would silently
 * under-report cost, worse than reporting it unpriced.
 */
export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  if (!is_record(document)) return table;

  for (const [name, raw] of Object.entries(document as Record<string, unknown>)) {
    if (!is_record(raw)) continue;
    const entry = raw as LiteLlmEntry;
    const input = finiteNumber(entry.input_cost_per_token);
    const output = finiteNumber(entry.output_cost_per_token);
    if (input === null || output === null) continue;

    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    const oneHourRate = finiteNumber(raw.cache_creation_input_token_cost_above_1hr);
    table.set(key, {
      inputCostPerToken: input,
      outputCostPerToken: output,
      cacheReadCostPerToken: finiteNumber(entry.cache_read_input_token_cost) ?? input,
      cacheCreationCostPerToken: finiteNumber(entry.cache_creation_input_token_cost) ?? input,
      ...(oneHourRate === null ? {} : { cacheCreation1hCostPerToken: oneHourRate }),
      longContextSteps: parseLongContextSteps(raw),
    });
  }

  const aliasCandidates = new Map<string, ModelRate | null>();
  for (const [key, rate] of table) {
    const alias = bareModelName(key);
    if (alias.length === 0 || alias === key || table.has(alias)) continue;
    const held = aliasCandidates.get(alias);
    if (held === undefined) {
      aliasCandidates.set(alias, rate);
    } else if (held !== null && !isDeepStrictEqual(held, rate)) {
      aliasCandidates.set(alias, null);
    }
  }
  for (const [alias, rate] of aliasCandidates) {
    if (rate !== null) table.set(alias, rate);
  }

  return table;
}

function normalizeRateKey(model: string): string {
  return model.trim().toLowerCase();
}

function bareModelName(key: string): string {
  const slash = key.lastIndexOf('/');
  return slash === -1 ? key : key.slice(slash + 1);
}

/**
 * Claude Code writes a bracketed variant suffix for the 1M context tier, which the rate table
 * does not know.
 */
function stripVariantSuffix(key: string): string {
  const bracket = key.indexOf('[');
  return bracket === -1 ? key : key.slice(0, bracket);
}

const UNPRICEABLE_MODELS = new Set(['<synthetic>', 'synthetic']);
const rateLookupCache = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let cache = rateLookupCache.get(table);
  if (cache === undefined) {
    cache = new Map();
    rateLookupCache.set(table, cache);
  }
  const cached = cache.get(model);
  if (cached !== undefined) return cached;
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  const result =
    bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName) ? null : (table.get(key) ?? null);
  if (cache.size < 1024) cache.set(model, result);
  return result;
}

function selectRecordRate(
  table: RateTable,
  model: string,
  totals: UsageTokenTotals,
  overrides?: RateTable,
): TokenPrices | null {
  const override = overrides?.get(model.trim());
  if (override !== undefined) return override;
  const rate = lookupRate(table, model);
  if (rate === null) return null;
  const promptTokens =
    totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
  return rate.longContextSteps.reduce<TokenPrices>(
    (prices, step) => (promptTokens > step.aboveTokens ? { ...prices, ...step.prices } : prices),
    rate,
  );
}

export interface PricedUsage {
  readonly costUsd: number;
  readonly costSource: UsageCostSource;
}

/**
 * Prices one request's tokens before aggregation.
 *
 * `reasoningTokens` is intentionally not charged separately: it is already
 * counted inside `outputTokens`.
 */
export function priceUsage(
  table: RateTable,
  model: string,
  totals: UsageTokenTotals,
  reportedCostUsd: number | null,
  overrides?: RateTable,
  cacheCreation1hTokens = 0,
): PricedUsage {
  const override = overrides?.get(model.trim());
  if (override === undefined && reportedCostUsd !== null && Number.isFinite(reportedCostUsd)) {
    return { costUsd: reportedCostUsd, costSource: 'providerReported' };
  }

  const rate = selectRecordRate(table, model, totals, overrides);
  if (rate === null) return { costUsd: 0, costSource: 'unpriced' };

  const oneHourTokens = Math.min(totals.cacheCreationTokens, Math.max(0, cacheCreation1hTokens));
  const oneHourRate = rate.cacheCreation1hCostPerToken ?? rate.cacheCreationCostPerToken;
  const costUsd =
    totals.uncachedInputTokens * rate.inputCostPerToken +
    totals.cachedInputTokens * rate.cacheReadCostPerToken +
    (totals.cacheCreationTokens - oneHourTokens) * rate.cacheCreationCostPerToken +
    oneHourTokens * oneHourRate +
    totals.outputTokens * rate.outputCostPerToken;

  return { costUsd, costSource: 'modelPriced' };
}

export function cacheSavingsUsd(
  table: RateTable,
  model: string,
  totals: UsageTokenTotals,
  overrides?: RateTable,
): number {
  const rate = selectRecordRate(table, model, totals, overrides);
  if (rate === null) return 0;
  return totals.cachedInputTokens * (rate.inputCostPerToken - rate.cacheReadCostPerToken);
}

export function priceUsageAndCacheSavings(
  table: RateTable,
  model: string,
  totals: UsageTokenTotals,
  reportedCostUsd: number | null,
  overrides?: RateTable,
  cacheCreation1hTokens = 0,
): PricedUsage & { readonly cacheSavingsUsd: number } {
  const rate = selectRecordRate(table, model, totals, overrides);
  const savings =
    rate === null
      ? 0
      : totals.cachedInputTokens * (rate.inputCostPerToken - rate.cacheReadCostPerToken);
  const override = overrides?.get(model.trim());
  if (override === undefined && reportedCostUsd !== null && Number.isFinite(reportedCostUsd)) {
    return { costUsd: reportedCostUsd, costSource: 'providerReported', cacheSavingsUsd: savings };
  }
  if (rate === null) return { costUsd: 0, costSource: 'unpriced', cacheSavingsUsd: 0 };
  const oneHourTokens = Math.min(totals.cacheCreationTokens, Math.max(0, cacheCreation1hTokens));
  const oneHourRate = rate.cacheCreation1hCostPerToken ?? rate.cacheCreationCostPerToken;
  const costUsd =
    totals.uncachedInputTokens * rate.inputCostPerToken +
    totals.cachedInputTokens * rate.cacheReadCostPerToken +
    (totals.cacheCreationTokens - oneHourTokens) * rate.cacheCreationCostPerToken +
    oneHourTokens * oneHourRate +
    totals.outputTokens * rate.outputCostPerToken;
  return { costUsd, costSource: 'modelPriced', cacheSavingsUsd: savings };
}
