import { linkLabels } from '../markdownLinks';
import { calendarDayText } from '../calendarDay';
import type { ChartBlock, ChartSeries, MeasureValue, HeadlineStatus, ChartProjection, ScalarChartPoint, CategoryChartRange, CategoryChartSummary, CategoryChartValue } from '../pageKit/contracts';
import type { LineChartDatum } from './components/line-chart-integrated';

export type ChartRangeSelection = CategoryChartRange['id'] | string;

const DAY_RANGES: CategoryChartRange['id'][] = ['week', 'month', 'all'];
export const RANGE_LABELS: Record<CategoryChartRange['id'], string> = { week: 'Week', month: 'Month', all: 'All time', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };

export function rangeChoices(block: ChartBlock, projection?: ChartProjection): [string, string][] {
  if (block.binding) return (projection?.kind === 'category' ? projection.range_choices ?? DAY_RANGES : []).map(id => [id, RANGE_LABELS[id]]);
  if (block.ranges?.length) return block.ranges.map(range => [range.id, range.label]);
  if ((block.measure_id || block.expectation) && (block.kind === 'line' || block.kind === 'bar')) return DAY_RANGES.map(id => [id, RANGE_LABELS[id]]);
  return [];
}

export function openingRange(choices: readonly string[]): string | undefined {
  return choices.includes('month') ? 'month' : choices[0];
}

export function chosenRange(saved: string, choices: readonly string[]): string {
  return choices.includes(saved) ? saved : openingRange(choices) ?? saved;
}

export function readingSuffix(block: ChartBlock): string {
  if (block.format?.suffix !== undefined) return block.format.suffix;
  const unit = block.unit ?? '';
  return /^\p{L}/u.test(unit) ? ` ${unit}` : unit;
}

export function formatReading(block: ChartBlock, value: number): string {
  if (!Number.isFinite(value)) return 'No reading';
  return `${block.format?.prefix ?? ''}${value.toLocaleString('en-US', {
    maximumFractionDigits: block.format?.decimals ?? 0,
    minimumFractionDigits: block.format?.decimals ?? 0,
  })}${readingSuffix(block)}`;
}

/** A reading as its author wrote it, unless the chart names a number of decimals. */
export function formatWrittenReading(block: ChartBlock, value: number): string {
  if (block.format?.decimals !== undefined || !Number.isFinite(value)) return formatReading(block, value);
  return `${block.format?.prefix ?? ''}${writtenFormat.format(writtenNumber(value))}${readingSuffix(block)}`;
}

export const writtenFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });

export function writtenNumber(value: number): number {
  // Fifteen digits drop the binary remainder of a stacked total, such as 0.1 + 0.2.
  return Number.isInteger(value) ? value : Number(value.toPrecision(15));
}

export function formatTrimmedReading(block: ChartBlock, value: number): string {
  if (!Number.isFinite(value)) return 'No reading';
  return `${block.format?.prefix ?? ''}${value.toLocaleString('en-US', {
    maximumFractionDigits: block.format?.decimals ?? 0,
  })}${readingSuffix(block)}`;
}

export function formatAxisTick(block: ChartBlock, value: number): string {
  const prefix = block.format?.prefix ?? '';
  const suffix = readingSuffix(block);
  const [scaled, scale] = Math.abs(value) >= 1e6 ? [value / 1e6, 'M'] : Math.abs(value) >= 1000 ? [value / 1000, 'k'] : [value, ''];
  const number = Number(scaled.toPrecision(12)).toLocaleString('en-US', { maximumSignificantDigits: 12, useGrouping: !!prefix }) + scale;
  return prefix ? `${prefix}${number}${suffix}` : suffix === '%' ? `${number}%` : number;
}

export function hasCountAxis(block: ChartBlock, projection?: ChartProjection, range = 'all'): boolean {
  const binding = block.binding;
  if (binding?.kind !== 'dataset' || !('field' in binding.metric) || projection?.kind !== 'category') return false;
  const field = binding.metric.field, selected = categoryRange(projection, range);
  const results = projection.dataset_results.filter(item => item.dataset_id === binding.dataset_id && selected && item.date >= selected.first_date && item.date <= selected.last_date);
  return results.length > 0 && results.every(item => item.output.fields.find(item => item.name === field)?.kind === 'count');
}

export function chartReadings(data: LineChartDatum[]): number[] {
  return data.flatMap(datum => Object.entries(datum.values).flatMap(([key, reading]) => key !== 'target' && reading !== undefined ? [reading] : []));
}

export function hasWholeAxis(block: ChartBlock, data: LineChartDatum[], projection?: ChartProjection, range = 'all'): boolean {
  const readings = chartReadings(data);
  return hasCountAxis(block, projection, range) || (readings.length > 0 && readings.every(Number.isInteger));
}

export function measureHeadlineLabel(block: ChartBlock, headline: Pick<ChartHeadline, 'value' | 'label' | 'day'>, today?: string): string | undefined {
  if (!block.measure_id || headline.value === undefined) return undefined;
  if (block.aggregate === 'sum' && headline.label === undefined) return 'Total';
  if (!headline.label) return undefined;
  return headline.day !== undefined && headline.day === today ? 'Today so far' : headline.label;
}

export function frameDays(block: ChartBlock, data: LineChartDatum[], projection: ChartProjection | undefined, range: string, today?: string): LineChartDatum[] {
  const day = (date: string, position: number): LineChartDatum => ({ key: date, label: date, position, values: {},
    axisLabel: /^\d{4}-\d{2}-\d{2}$/.test(date) ? calendarDayText(date) : date });
  const selected = categoryRange(projection, range);
  let first = selected?.first_date ?? data[0]?.axisLabel ?? data[0]?.key, last = selected?.last_date ?? data.at(-1)?.axisLabel ?? data.at(-1)?.key;
  if (block.measure_id && !selected) {
    last = today ?? data.at(-1)?.key;
    const back = range === 'week' ? 6 : range === 'month' ? 29 : undefined;
    if (last && back !== undefined) { const start = new Date(last + 'T12:00:00Z'); start.setUTCDate(start.getUTCDate() - back); first = start.toISOString().slice(0, 10); }
    else first = data[0]?.key ?? last;
  }
  if (!last) return [];
  return first && first !== last ? [day(first, 0), day(last, 1)] : [day(last, 1)];
}

export function shownRange(range: unknown): CategoryChartRange['id'] | undefined {
  return typeof range === 'string' && Object.hasOwn(RANGE_LABELS, range) ? range as CategoryChartRange['id'] : undefined;
}

export function categoryRange(projection: ChartProjection | undefined, range = 'all'): CategoryChartRange | undefined {
  if (projection?.kind !== 'category') return undefined;
  const opening = openingRange(projection.range_choices ?? []);
  return projection.ranges.find(item => item.id === range) ?? projection.ranges.find(item => item.id === opening) ?? projection.ranges.find(item => item.id === 'all') ?? projection.ranges[0];
}

function periodLabels(range: CategoryChartRange['id'], date: string): { label: string; axisLabel: string } {
  const format = (options: Intl.DateTimeFormatOptions) => calendarDayText(date, options);
  if (range === 'monthly') return { label: format({ month: 'long', year: 'numeric' }), axisLabel: format({ month: 'short' }) };
  const short = format({ month: 'short', day: 'numeric' });
  return range === 'weekly' ? { label: `Week of ${short}`, axisLabel: short } : { label: short, axisLabel: short };
}

const isFullDate = (label: string) => /^\d{4}-\d{2}-\d{2}$/.test(label) && !Number.isNaN(Date.parse(label));

export function hasDateAxis(block: ChartBlock, data: LineChartDatum[], projection?: ChartProjection, range = 'all'): boolean {
  if (block.binding) return categoryRange(projection, range)?.axis === 'date';
  if (block.expectation || block.measure_id) return true;
  return data.length > 0 && data.every(datum => isFullDate(datum.key));
}

export function categoryNumber(value: CategoryChartValue | null | undefined): number | undefined {
  return value?.status === 'value' && value.value !== null && Number.isFinite(value.value) ? value.value : undefined;
}

export function combinedCoverage(statuses: Array<MeasureValue['coverage_status'] | undefined>): MeasureValue['coverage_status'] {
  return statuses.includes('partial') ? 'partial' : statuses.includes('unknown') ? 'unknown' : statuses.includes('complete') ? 'complete' : 'not_applicable';
}

export function categoryCoverage(summary?: CategoryChartSummary): MeasureValue['coverage_status'] {
  return combinedCoverage([summary?.actual.partial ? 'partial' : summary?.actual.coverage_status, summary?.comparison?.partial ? 'partial' : summary?.comparison?.coverage_status]);
}

export function seriesKey(series: ChartSeries, index: number): string {
  return series.key ?? (index === 0 ? 'actual' : series.name);
}

export function selectedSeries(block: ChartBlock, range: string, projection?: ChartProjection): ChartSeries[] {
  if (block.binding) return categoryRange(projection, range)?.series.map(item => ({
    key: item.key, name: item.label,
    points: item.points.map(point => ({ label: point.label, value: categoryNumber(point.actual) ?? null })),
  })) ?? [];
  const series = block.ranges?.find(item => item.id === range)?.series ?? block.series ?? block.ranges?.[0]?.series ?? [];
  return block.measure_id ? series.slice(0, 1) : series;
}

export function selectedTarget(block: ChartBlock, range: string): number | undefined {
  const selected = block.ranges?.find(item => item.id === range) ?? (!block.series ? block.ranges?.[0] : undefined);
  return selected?.target ?? block.target;
}

export function selectedDomain(block: ChartBlock, range: string): ChartBlock['domain'] {
  const selected = block.ranges?.find(item => item.id === range) ?? (!block.series ? block.ranges?.[0] : undefined);
  return selected?.domain ?? block.domain;
}

/** Every label once, in the order of the first series. A label that only a later series has goes
 *  before the next label that both have, or at the end. */
function mergedLabels(series: ChartSeries[]): string[] {
  const order: string[] = [];
  for (const { points } of series) points.forEach(({ label }, index) => {
    if (order.includes(label)) return;
    const next = points.slice(index + 1).find(later => order.includes(later.label));
    order.splice(next ? order.indexOf(next.label) : order.length, 0, label);
  });
  return order;
}

export function chartData(block: ChartBlock, values: MeasureValue[], range: ChartRangeSelection, projection?: ChartProjection): LineChartDatum[] {
  if (block.binding) {
    const selected = categoryRange(projection, range);
    if (!selected) return [];
    const points = new Map<string, LineChartDatum>();
    const empty = Object.fromEntries(selected.series.map(item => [item.key, undefined]));
    const summaries = new Map(selected.point_summaries.map(item => [item.key, item.summary]));
    const dates = new Map<string, string>();
    for (const series of selected.series) for (const point of series.points) {
      const datum = points.get(point.key) ?? {
        key: point.key,
        ...(selected.axis === 'date' && point.date ? periodLabels(selected.id, point.date) : { label: linkLabels(point.label), axisLabel: linkLabels(point.label) }),
        values: { ...empty },
      };
      datum.values[series.key] = categoryNumber(point.actual);
      const summary = summaries.get(point.key);
      if (summary) datum.values.target = categoryNumber(summary.comparison);
      if (selected.axis === 'category' && series.key === 'actual') datum.comparisons = { actual: summary?.meets_expectation ?? null };
      if (selected.axis === 'date' && point.date) dates.set(point.key, point.date);
      points.set(point.key, datum);
    }
    const data = [...points.values()];
    const first = Date.parse(dates.get(data[0]?.key) ?? ''), last = Date.parse(dates.get(data.at(-1)?.key ?? '') ?? '');
    return data.map(datum => ({ ...datum, ...(selected.axis === 'date' && last > first ? { position: (Date.parse(dates.get(datum.key) ?? '') - first) / (last - first) } : {}) }));
  }
  if (block.expectation) {
    if (projection?.kind !== 'scalar') return [];
    const cutoff = Date.parse(projection.today) - (range === 'week' ? 6 : 29) * 86400000;
    const points = projection.points.filter(point => range !== 'week' && range !== 'month' || point.date <= projection.today && Date.parse(point.date) >= cutoff);
    const first = Date.parse(points[0]?.date ?? ''), last = Date.parse(points.at(-1)?.date ?? '');
    return points.map(point => ({
      key: point.date, label: calendarDayText(point.date),
      axisLabel: calendarDayText(point.date),
      ...(last > first ? { position: (Date.parse(point.date) - first) / (last - first) } : {}),
      values: { actual: point.actual.status === 'value' ? point.actual.value ?? undefined : undefined, target: point.expected.status === 'value' ? point.expected.value ?? undefined : undefined },
      breakBefore: { target: point.break_before },
      comparisons: { actual: point.meets_expectation },
      observation: point.actual, coverage_status: combinedCoverage([point.actual.coverage_status, point.expected.coverage_status]),
      coverage_reasons: [...point.actual.coverage_reasons, ...point.expected.coverage_reasons],
    }));
  }
  const selected = selectedSeries(block, range);
  const target = selectedTarget(block, range);
  const missingCategories = Object.fromEntries((block.measure_id ? [] : selected).map((series, index) => [seriesKey(series, index), undefined]));
  let data: LineChartDatum[];
  if (block.measure_id) {
    const actual = values.filter(v => v.measure_id === block.measure_id).sort((a, b) => a.date.localeCompare(b.date));
    const latest = actual.at(-1)?.date;
    const cutoff = latest ? Date.parse(latest) - (range === 'week' ? 6 : range === 'month' ? 29 : Infinity) * 86400000 : -Infinity;
    data = actual.filter(v => Date.parse(v.date) >= cutoff).map(v => ({
      key: v.date, label: calendarDayText(v.date),
      axisLabel: calendarDayText(v.date),
      values: { actual: v.value ?? undefined }, observation: v, coverage_status: v.coverage_status, coverage_reasons: v.coverage_reasons,
    }));
  } else {
    const points = new Map<string, LineChartDatum>();
    selected.forEach((series, index) => series.points.forEach(p => {
      const d = points.get(p.label) ?? { key: p.label, label: linkLabels(p.axis ?? p.label), axisLabel: linkLabels(p.axis ?? p.label), values: {} };
      d.values[seriesKey(series, index)] = p.value ?? undefined;
      points.set(p.label, d);
    }));
    data = mergedLabels(selected).map(label => points.get(label)!);
  }
  const dated = data.every(d => isFullDate(d.key));
  if (dated) data.sort((a, b) => a.key.localeCompare(b.key));
  const first = Date.parse(data[0]?.key ?? ''), last = Date.parse(data.at(-1)?.key ?? '');
  return data.map(d => {
    const comparison = block.reference?.length ? referenceAt(block, d.key) : target;
    const actual = d.values.actual;
    const direction = block.direction ?? (block.kind === 'time-budget' ? 'atmost' : 'atleast');
    return {
      ...d,
      ...(dated && last > first ? { position: (Date.parse(d.key) - first) / (last - first) } : {}),
      values: { ...missingCategories, ...d.values, ...(comparison === undefined ? {} : { target: comparison }) },
      ...(block.measure_id ? { comparisons: { actual: actual === undefined || comparison === undefined
        ? null : direction === 'atmost' ? actual <= comparison : actual >= comparison } } : {}),
    };
  });
}

export interface ChartWeeks { block: ChartBlock; data: LineChartDatum[]; range: string; averaged: boolean }

/** The same dates drawn by week, or undefined when weeks would not draw fewer columns. */
export function chartWeeks(block: ChartBlock, data: LineChartDatum[], range: string, projection?: ChartProjection): ChartWeeks | undefined {
  if (!hasDateAxis(block, data, projection, range)) return undefined;
  if (block.binding) {
    const days = categoryRange(projection, range), weekly = projection?.kind === 'category' ? projection.ranges.find(item => item.id === 'weekly') : undefined;
    if (!days || !weekly || days.id === 'weekly' || days.id === 'monthly') return undefined;
    const since = weekStart(days.first_date), weeks = chartData(block, [], 'weekly', projection).filter(week => week.key >= since);
    return weeks.length && weeks.length < data.length ? { block, data: weeks, range: 'weekly', averaged: false } : undefined;
  }
  const averaged = block.aggregate !== 'sum', grouped = new Map<string, LineChartDatum[]>();
  for (const datum of data) grouped.set(weekStart(datum.key), [...grouped.get(weekStart(datum.key)) ?? [], datum]);
  if (grouped.size >= data.length) return undefined;
  const keys = [...new Set(data.flatMap(datum => Object.keys(datum.values)))];
  // An average of whole readings needs a decimal, or a small one reads as 0.
  const written = Math.max(...chartReadings(data).map(reading => writtenFormat.format(writtenNumber(reading)).split('.')[1]?.length ?? 0));
  const decimals = Math.max(1, block.format?.decimals ?? Math.min(4, written));
  const weeks = [...grouped].map(([monday, days]): LineChartDatum => ({
    key: `week:${monday}`, ...periodLabels('weekly', monday),
    values: Object.fromEntries(keys.map(key => {
      // The parts of a stacked chart share the same days, so they still add up to the average total.
      const read = days.filter(day => block.stacked && key !== 'target' ? chartReadings([day]).length > 0 : day.values[key] !== undefined).length;
      const known = days.flatMap(day => day.values[key] === undefined ? [] : [day.values[key]!]), sum = known.reduce((total, value) => total + value, 0);
      return [key, !known.length ? undefined : averaged ? Number((sum / read).toFixed(decimals)) : sum];
    })),
  }));
  // The verdict of a week compares its own reading with its own target.
  return { block: { ...block, expectation: undefined, ...(averaged ? { format: { ...block.format, decimals } } : {}) }, data: weeks, range, averaged };
}

function weekStart(date: string): string {
  const day = new Date(date + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

export function referenceAt(block: ChartBlock, date: string): number | undefined {
  const refs = [...(block.reference ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const exact = refs.find(r => r.date === date);
  if (exact) return exact.value;
  const before = refs.filter(r => r.date < date).at(-1), after = refs.find(r => r.date > date);
  if (!before || !after) return undefined;
  return before.value + (after.value - before.value) * (Date.parse(date) - Date.parse(before.date)) / (Date.parse(after.date) - Date.parse(before.date));
}

export function readChartPreference(key: string): { range: string; expanded: boolean; hidden: string[] } {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    return { range: typeof v?.range === 'string' ? v.range : 'month', expanded: v?.expanded === true,
      hidden: Array.isArray(v?.hidden) ? v.hidden.filter((item: unknown): item is string => typeof item === 'string') : [] };
  } catch { return { range: 'month', expanded: false, hidden: [] }; }
}

export function inspectedReading(data: LineChartDatum[], activeKey: string | null): LineChartDatum | undefined {
  return data.find(d => d.key === activeKey) ?? data.at(-1);
}

export function compositionTotal(data: LineChartDatum[], reading: LineChartDatum | undefined): number | undefined {
  const keys = [...new Set(data.flatMap(d => Object.keys(d.values)))].filter(key => key !== 'target');
  if (!reading || !keys.length || keys.some(key => reading.values[key] === undefined)) return undefined;
  return keys.reduce((sum, key) => sum + reading.values[key]!, 0);
}

export function allocationSummary(series: ChartSeries[], reading: LineChartDatum | undefined, summary?: CategoryChartSummary): string {
  const values = series.map((item, index) => ({ name: linkLabels(item.name), index, value: reading?.values[seriesKey(item, index)] }));
  if (values.some(item => item.value === undefined)) return summary ? 'Some category readings are unavailable' : 'Current reading unavailable';
  const total = summary ? categoryNumber(summary.actual) : values.reduce((sum, item) => sum + item.value!, 0);
  if (total === undefined) return 'Current reading unavailable';
  if (total <= 0) return '';
  if (summary) return [...values].sort((a, b) => b.value! - a.value! || a.index - b.index).map(item => `${(item.value! / total * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}% ${item.name.toLowerCase()}`).join(', ');
  const shares = values.map(item => ({ ...item, exact: item.value! / total * 100, percent: Math.floor(item.value! / total * 100) }));
  const remaining = 100 - shares.reduce((sum, item) => sum + item.percent, 0);
  [...shares].sort((a, b) => (b.exact - b.percent) - (a.exact - a.percent) || a.index - b.index).slice(0, remaining).forEach(item => item.percent++);
  return shares.sort((a, b) => b.exact - a.exact || a.index - b.index).map(item => `${item.percent}% ${item.name.toLowerCase()}`).join(', ');
}

export interface ChartHeadline { figureLabel?: string; value: number | undefined; target: number | undefined; label: string | undefined; day?: string; missingCount: number; point?: ScalarChartPoint; categorySummary?: CategoryChartSummary; coverage_status?: MeasureValue['coverage_status'] }

export function chartHeadline(block: ChartBlock, data: LineChartDatum[], activeKey: string | null = null, projection?: ChartProjection, range = 'all'): ChartHeadline {
  if (block.binding) {
    const selected = categoryRange(projection, range);
    const inspected = activeKey ? selected?.point_summaries.find(item => item.key === activeKey) : undefined;
    const summary = inspected?.summary ?? selected?.summary;
    return {
      figureLabel: inspected ? data.find(item => item.key === inspected.key)?.label : selected?.headline_label ? selected.headline_label + (block.headline === 'most_recent' && summary?.date ? `, ${periodLabels(selected.headline_label === 'Most recent week' ? 'weekly' : selected.headline_label === 'Most recent month' ? 'monthly' : 'daily', summary.date).label}` : '') + (summary?.actual.partial ? '. Some readings missing' : '') : undefined,
      value: categoryNumber(summary?.actual), target: categoryNumber(summary?.comparison),
      label: inspected ? data.find(item => item.key === inspected.key)?.label : summary?.date ?? undefined,
      missingCount: summary?.actual.missing_dates.length ?? 0, categorySummary: summary, coverage_status: categoryCoverage(summary),
    };
  }
  if (block.expectation) {
    const scalar = projection?.kind === 'scalar' ? projection : undefined;
    const reading = data.find(item => item.key === (activeKey ?? scalar?.summary_date));
    return { value: reading?.values.actual, target: reading?.values.target, label: reading?.label, missingCount: data.filter(item => item.values.actual === undefined).length, point: scalar?.points.find(point => point.date === reading?.key), coverage_status: reading?.coverage_status };
  }
  const reading = inspectedReading(data, activeKey);
  const primary = block.measure_id ? 'actual' : selectedSeries(block, range)[0] ? seriesKey(selectedSeries(block, range)[0], 0) : 'actual';
  const missingCount = data.filter(d => d.values[primary] === undefined).length;
  if (block.stacked || block.kind === 'allocation') {
    return { value: compositionTotal(data, reading), target: reading?.values.target, label: reading?.label, missingCount, coverage_status: reading?.coverage_status };
  }
  if (block.aggregate === 'sum' && !activeKey) {
    const sum = (key: string) => {
      const known = data.flatMap(d => d.values[key] === undefined ? [] : [d.values[key]!]);
      return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
    };
    return { value: sum(primary), target: sum('target'), label: undefined, missingCount, coverage_status: combinedCoverage([...data.map(item => item.coverage_status), ...(block.measure_id && missingCount ? ['unknown' as const] : [])]) };
  }
  const value = reading?.values[primary];
  return { value: (block.kind === 'progress' || block.kind === 'time-budget') && value !== undefined && value < 0 ? undefined : value, target: reading?.values.target, label: reading?.label, day: reading?.key, missingCount, coverage_status: reading?.coverage_status };
}

export function chartTone(block: ChartBlock, value: number | undefined, target: number | undefined, point?: ScalarChartPoint, categorySummary?: CategoryChartSummary): HeadlineStatus {
  if (block.binding) return categorySummary?.meets_expectation == null ? 'neutral' : categorySummary.meets_expectation ? 'good' : block.below_target_tone ?? 'bad';
  if (block.expectation) return point?.meets_expectation == null ? 'neutral' : point.meets_expectation ? 'good' : block.below_target_tone ?? 'bad';
  if (value === undefined || target === undefined) return 'neutral';
  const good = (block.direction ?? (block.kind === 'time-budget' ? 'atmost' : 'atleast')) === 'atmost' ? value <= target : value >= target;
  return good ? 'good' : block.below_target_tone ?? 'bad';
}

export function comparisonText(block: ChartBlock, value: number | undefined, target: number | undefined, point?: ScalarChartPoint, categorySummary?: CategoryChartSummary): string {
  if (block.binding && categorySummary?.difference == null) return '';
  if (block.expectation && point?.difference == null) return '';
  if (value === undefined || target === undefined) return '';
  const signedDifference = block.binding ? categorySummary!.difference! : block.expectation ? point!.difference! : value - target;
  const difference = Math.abs(signedDifference);
  const decimals = block.comparison_decimals ?? block.format?.decimals ?? 0;
  const formatDifference = (quantity: number) => block.difference_unit === 'pp'
    ? `${quantity.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} pp`
    : formatReading({ ...block, format: { ...block.format, decimals } }, quantity);
  if (block.expectation && point?.meets_expectation == null || block.binding && categorySummary?.meets_expectation == null) return '';
  const amount = formatDifference(difference);
  if (block.kind === 'progress') return signedDifference === 0 ? 'Target reached' : amount + (signedDifference < 0 ? ' remaining' : ' beyond target');
  if (block.kind === 'time-budget') return signedDifference === 0 ? 'Budget used' : amount + (signedDifference < 0 ? ' remaining' : ' over budget');
  const label = block.target_label ?? (block.direction === 'atmost' ? 'limit' : 'target');
  if ((block.expectation || block.binding ? signedDifference === 0 : difference < .0001) && block.kind !== 'bar' && !block.aggregate) return `On ${label}`;
  if (signedDifference < 0 && block.direction === 'atmost' && block.within_limit_label === 'remaining') return `${amount} remaining`;
  if (signedDifference < 0 && block.direction !== 'atmost' && label === 'target' && block.shortfall_label === 'to target') return `${amount} to target`;
  return `${amount} ${block.direction === 'atmost' ? (signedDifference <= 0 ? 'under' : 'over') : (signedDifference >= 0 ? 'above' : 'below')} ${label}`;
}

export function allocationData(data: LineChartDatum[], series: ChartSeries[], selected?: CategoryChartRange, activeKey: string | null = null): { reading: LineChartDatum | undefined; series: ChartSeries[]; total: number | undefined; summary?: CategoryChartSummary } {
  if (!selected) {
    const reading = inspectedReading(data, activeKey);
    return { reading, series, total: compositionTotal(data, reading) };
  }
  const inspected = activeKey ? selected.point_summaries.find(item => item.key === activeKey) : undefined;
  if (inspected) return { reading: data.find(item => item.key === inspected.key), series, total: categoryNumber(inspected.summary.actual), summary: inspected.summary };
  const members = selected.series.filter(item => item.summary !== null);
  return {
    reading: { key: 'range', label: selected.label, values: Object.fromEntries(members.map(item => [item.key, categoryNumber(item.summary)])) },
    series: series.filter(item => members.some(member => member.key === item.key)),
    total: categoryNumber(selected.summary.actual), summary: selected.summary,
  };
}

export function missingReadingText(data: LineChartDatum[], label?: string): string {
  if (!data.some(d => Object.entries(d.values).some(([key, value]) => key !== 'target' && value !== undefined))) return 'No readings yet';
  return label ? `No reading for ${label}` : 'No readings in this range';
}

/** What a figure without its card must still say: no reading, an older day, or missing readings. */
export function figureNote(block: ChartBlock, data: LineChartDatum[], headline: ChartHeadline, today?: string): string | undefined {
  if (headline.value === undefined) return missingReadingText(data, headline.label).replace('No', 'no');
  if (block.binding) {
    const { date } = headline.categorySummary ?? {};
    if (block.headline === 'most_recent' && date && date !== today) return calendarDayText(date);
    return headline.missingCount > 0 || headline.categorySummary?.actual.partial ? 'some readings missing' : undefined;
  }
  if (block.aggregate === 'sum') return headline.missingCount > 0 ? 'some readings missing' : undefined;
  const day = headline.point?.date ?? headline.day;
  return block.measure_id && day !== today ? headline.label : undefined;
}
