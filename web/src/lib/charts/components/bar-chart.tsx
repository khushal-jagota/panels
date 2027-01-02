import { drawnScale } from '../lib/drawn-scale';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring } from 'motion/react';
import { BarController, BarElement, CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, type ChartDataset } from 'chart.js';
import type { ChartBlock, ChartSeries, ChartProjection } from '../../pageKit/contracts';
import { pointerFollowSpring, type LineChartDatum } from './line-chart-integrated';
import { chartHeadline, chartTone, formatReading, formatWrittenReading, formatAxisTick, hasWholeAxis, chartReadings, categoryRange, seriesKey } from '../presentation';
import { motionTokens } from '../lib/chart-motion';
import { SeriesLegend } from './series-legend';
import { NamedRows } from './named-rows';
import { seriesColor } from './indicators';
import tipStyles from './line-chart.module.css';

const TOTAL = '__total', SINGLE_SHARE = .78;

/** The smallest round number at or above the largest reading. */
export function roundTop(largest: number): number {
  if (largest <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(largest));
  return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8].find(step => step * power >= largest) ?? 10) * power;
}

/** Resolve token references before passing colors to the canvas. */
export function resolveTokens(css: string, value: (token: string) => string): string {
  return css.replace(/var\((--[a-z0-9-]+)\)/g, (_, name: string) => value(name));
}

Chart.register(BarController, LineController, BarElement, LineElement, PointElement, CategoryScale, LinearScale);

function subscribeTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function Bars({ block, data, series, compact, activeKey, onActive, projection, range = 'all', dateAxis, showLegend = false, loading = false, onColumnWidth }: {
  showLegend?: boolean; loading?: boolean; block: ChartBlock; data: LineChartDatum[]; series: ChartSeries[]; compact: boolean; dateAxis: boolean; activeKey: string | null; onActive: (d: LineChartDatum | null) => void; projection?: ChartProjection; range?: string;
  onColumnWidth?: (column: number, plot: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null), chart = useRef<Chart<'bar' | 'line'> | null>(null);
  const callback = useRef(onActive); callback.current = onActive;
  // Touch can synthesize mouse events without a mouse pointer transition.
  const pointerOrigin = useRef<string | null>(null);
  const inspectionSource = useRef<'mouse' | 'keyboard' | 'touch' | null>(null);
  const found = data.findIndex(datum => datum.key === activeKey);
  const index = found < 0 ? null : found;
  const shown = useRef<number | null>(null), wanted = useRef(index), moving = useRef(false), drawnKeys = useRef('');
  wanted.current = index;
  function repaint() {
    const c = chart.current;
    if (!c || moving.current || shown.current === wanted.current) return;
    shown.current = wanted.current;
    c.update('none');
  }
  const reduce = useReducedMotion();
  // The canvas holds resolved colors, so a theme change must draw it again.
  const theme = useSyncExternalStore(subscribeTheme, () => document.documentElement.dataset.theme, () => undefined);
  const format = showLegend ? formatWrittenReading : formatReading;
  const readingless = loading || chartReadings(data).length === 0;
  const plotted = series.length ? series : [{ name: block.title ?? 'Current', points: [] }];
  const summaries = new Map(categoryRange(projection, range)?.point_summaries.map(item => [item.key, item.summary]));
  const byProject = projection?.kind === 'category' && projection.split_by_project;
  const collapsed = !!block.stacked, single = collapsed || plotted.length === 1;
  const toneOf = (d: LineChartDatum) => {
    const summary = summaries.get(d.key);
    if (d.values.target === undefined && !(block.binding && summary?.comparison)) return 'good';
    return chartTone(block, d.values[parts[0].key], d.values.target, projection?.kind === 'scalar' ? projection.points.find(item => item.date === d.key) : undefined, summary);
  };
  // The chart keeps the plugin of its first draw, so the plugin reads the current render from here.
  const measureColumn = useRef<(c: Chart) => void>(() => {});
  measureColumn.current = c => {
    const slot = (c.chartArea.right - c.chartArea.left) / data.length;
    // Chart.js gives side-by-side columns .8 of the slot, and each column .9 of its part.
    if (slot > 0) onColumnWidth?.(slot * (single ? SINGLE_SHARE : .8 * .9 / plotted.length), c.width);
  };
  const parts = plotted.map((item, i) => ({ key: block.measure_id && i === 0 ? 'actual' : seriesKey(item, i), label: item.name, color: seriesColor(item, i) }));
  const totalOf = (d: LineChartDatum) => {
    const known = parts.flatMap(part => d.values[part.key] === undefined ? [] : [d.values[part.key]!]);
    return known.length ? known.reduce((sum, value) => sum + value, 0) : undefined;
  };
  const asRows = !dateAxis && !collapsed && plotted.length === 1 && !readingless && chartReadings(data).every(value => value >= 0);
  const targets = data.some(d => d.values.target !== undefined) ? [{ key: 'target', label: block.target_label ?? 'Target', color: 'var(--chart-reference)' }] : [];
  const entries = [...parts, ...targets];

  const [legendInset, setLegendInset] = useState(0);
  useEffect(() => {
    if (!ref.current) { chart.current?.destroy(); chart.current = null; return; }
    const tokens = getComputedStyle(ref.current), color = (token: string) => tokens.getPropertyValue(token).trim();
    const resolve = (css: string) => resolveTokens(css, color);
    const axis = { color: (showLegend && color('--chart-axis')) || color('--chart-muted'), font: showLegend ? { size: 13, lineHeight: 16 / 13 } : { size: 11 } };
    const drawn = collapsed ? [{ key: TOTAL, label: 'Total', color: '' }, ...targets] : entries;
    const blue = color('--chart-primary'), muted = color('--chart-muted');
    const datasets: ChartDataset<'bar' | 'line', (number | null)[]>[] = drawn.map(entry => entry.key === 'target' ? {
      type: 'line', label: entry.label, data: data.map(d => d.values.target ?? null),
      borderColor: color('--chart-reference'), borderDash: [4, 5], borderWidth: 1.5, pointRadius: 0,
    } : {
      type: 'bar', label: entry.label, data: data.map(d => (entry.key === TOTAL ? totalOf(d) : d.values[entry.key]) ?? null),
      backgroundColor: collapsed ? data.map(d => totalOf(d) === 0 ? color('--chart-budget-track') : blue)
        : !single ? resolve(entry.color)
        : data.map(d => { const tone = toneOf(d); return tone === 'good' ? blue : tone === 'neutral' ? muted : `${blue}8c`; }),
      borderRadius: Number.parseFloat(color('--chart-mark-radius')),
      borderSkipped: 'start',
      ...(single ? { maxBarThickness: 72, minBarLength: 2, categoryPercentage: 1, barPercentage: SINGLE_SHARE } : { maxBarThickness: 40 }),
    });
    datasets.forEach(dataset => {
      if (dataset.type !== 'bar') return;
      const solid = dataset.backgroundColor;
      const at = (i: number) => (Array.isArray(solid) ? solid[i] : solid) as string;
      dataset.backgroundColor = ({dataIndex: i}) => shown.current === null || shown.current === i ? at(i) : at(i).length === 9 ? `${at(i).slice(0, 7)}3f` : `${at(i)}73`;
      dataset.hoverBackgroundColor = context => at(context.dataIndex);
    });
    const drawnValues = datasets.flatMap(dataset => (dataset.data as (number | null)[]).filter(value => value !== null));
    const top = !block.domain && drawnValues.length && drawnValues.every(value => value >= 0) ? roundTop(Math.max(...drawnValues)) : undefined;
    const configuration = {
      type: 'bar', data: { labels: data.map(d => d.axisLabel), datasets },
      plugins: [{ id: 'columnWidth', afterUpdate: c => measureColumn.current(c) }],
      options: {
        responsive: true, maintainAspectRatio: false,
        events: ['mousemove', 'mouseout', 'touchstart', 'touchmove'],
        animation: reduce ? false : { duration: motionTokens.duration.bar * 1000, easing: 'easeInOutCubic', onComplete: () => { moving.current = false; repaint(); } },
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: top ? 6 : 0 } },
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false },
        },
        scales: {
          x: { border: { display: false }, grid: { display: false }, ticks: { ...axis, maxRotation: 0, maxTicksLimit: dateAxis ? 4 : undefined } },
          y: { position: showLegend ? 'left' : 'right', beginAtZero: true, min: block.domain?.[0], max: block.domain?.[1] ?? top, border: { display: false }, grid: { color: color('--chart-grid') }, ticks: { ...axis, display: !readingless, maxTicksLimit: 5, ...(top ? { stepSize: top } : {}), precision: hasWholeAxis(block, data, projection, range) ? 0 : undefined, callback: v => formatAxisTick(block, Number(v)) } },
        },
        onHover: (event, elements) => {
          const i = elements[0]?.index ?? null;
          inspectionSource.current = i === null ? null : event.native?.type.startsWith('touch') ? 'touch' : 'mouse';
          callback.current(i === null ? null : data[i]);
        },
      },
    } satisfies import('chart.js').ChartConfiguration<'bar' | 'line'>;
    shown.current = index;
    moving.current = !reduce;
    const current = chart.current;
    const keys = data.map(d => d.key).join('\u0000'), sameDays = keys === drawnKeys.current;
    drawnKeys.current = keys;
    if (current) {
      // Chart.js keeps a dataset's bars only while the dataset object is the same one; a new
      // object draws new bars from zero.
      current.data.labels = configuration.data.labels;
      current.data.datasets = !sameDays ? datasets : datasets.map((next, i) => {
        const kept = current.data.datasets[i] as unknown as Record<string, unknown> | undefined;
        if (!kept || kept.type !== next.type) return next;
        for (const key of Object.keys(kept)) if (!(key in next)) delete kept[key];
        return Object.assign(kept, next) as unknown as typeof next;
      });
      current.options = configuration.options;
      current.update();
    } else {
      chart.current = new Chart<'bar' | 'line'>(ref.current, configuration);
    }
    if (showLegend) setLegendInset(Math.max(0, Math.round(chart.current?.chartArea?.left ?? 0)));
  }, [data, block, series, reduce, projection, range, dateAxis, showLegend, readingless, theme, asRows]);

  useEffect(repaint, [index]);

  const tip = useRef<HTMLDivElement>(null), pointer = useRef<{ x: number; y: number } | null>(null), tipShown = useRef(false);
  const tipX = useMotionValue(0), tipY = useMotionValue(0), tipSpringX = useSpring(tipX, pointerFollowSpring), tipSpringY = useSpring(tipY, pointerFollowSpring);
  function placeTip() {
    const node = tip.current, host = node?.parentElement, area = chart.current?.chartArea;
    if (!node || !host || !area || index === null) { tipShown.current = false; return; }
    const at = pointer.current ?? { x: area.left + (index + .5) / data.length * (area.right - area.left), y: area.top + node.offsetHeight / 2 };
    const box = host.getBoundingClientRect(), scale = drawnScale(host);
    const right = at.x + 14, above = box.top / scale;
    const x = right + node.offsetWidth > host.clientWidth ? Math.max(0, at.x - 14 - node.offsetWidth) : right;
    const y = Math.max(8 - above, Math.min(at.y + 14, innerHeight / scale - 8 - above - node.offsetHeight));
    tipX.set(x); tipY.set(y);
    if (reduce || !tipShown.current) { tipSpringX.jump(x); tipSpringY.jump(y); }
    tipShown.current = true;
  }
  useLayoutEffect(placeTip, [index, data, reduce]);
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const scale = drawnScale(event.currentTarget);
    pointer.current = { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
    placeTip();
  };

  useEffect(() => () => { chart.current?.destroy(); chart.current = null; }, []);

  function inspect(i: number | null, source: 'keyboard' | null = null) {
    inspectionSource.current = i === null ? null : source;
    callback.current(i === null ? null : data[i]);
    const c = chart.current;
    if (!c) return;
    const elements = i === null ? [] : c.data.datasets.map((_, datasetIndex) => ({ datasetIndex, index: i }))
      .filter(e => c.isDatasetVisible(e.datasetIndex) && c.data.datasets[e.datasetIndex].data[e.index] !== null);
    c.setActiveElements(elements);
    c.update('none');
  }
  const selected = index === null ? undefined : data[index];
  const reading = chartHeadline(block, data, selected?.key ?? null, projection, range).value;
  const readingLabel = selected?.label ?? (block.binding ? categoryRange(projection, range)?.label : data.at(-1)?.label) ?? 'No readings';
  if (asRows) return <NamedRows data={data} valueKey={parts[0].key} sorted={!!block.binding} domain={block.domain} toneOf={toneOf} activeKey={activeKey} onActive={onActive}
    format={value => format(block, value)} formatScale={value => formatAxisTick(block, value)} />;
  const total = selected && collapsed ? totalOf(selected) : undefined;
  const listed = selected ? parts.filter(part => (selected.values[part.key] ?? 0) !== 0) : [];
  if (collapsed && selected) listed.sort((a, b) => selected.values[b.key]! - selected.values[a.key]!);
  const tipRow = (key: string, label: string, value: number, color?: string) => <p key={key} data-tooltip-series={key} className={tipStyles.tipRow} style={{ '--series': color } as React.CSSProperties}>
    {color && <span className={tipStyles.tipSwatch} data-dashed={key === 'target' || undefined} data-square={key !== 'target' || undefined} />}
    <span className={tipStyles.tipName}>{label}</span><span className={tipStyles.tipValue}>{format(block, value)}</span>
  </p>;
  return <>
    {!byProject && showLegend && !collapsed && <SeriesLegend series={entries} inset={legendInset} />}
    <div className="bar-plot" style={{ height: block.plot_height ?? (showLegend ? 156 : compact ? 146 : 242) }} onPointerMoveCapture={follow} onPointerDownCapture={follow}>
      <canvas ref={ref} role="slider" tabIndex={data.length ? 0 : -1} aria-label={`${block.title ?? 'Chart'}, explore observations`}
        aria-valuemin={1} aria-valuemax={Math.max(1, data.length)} aria-valuenow={Math.max(1, (index ?? data.length - 1) + 1)}
        aria-valuetext={`${readingLabel}: ${reading === undefined ? 'No reading' : format(block, reading)}`}
        onPointerEnter={event => { pointerOrigin.current = event.pointerType; }}
        onPointerMove={event => { pointerOrigin.current = event.pointerType; }}
        onPointerDown={event => { pointerOrigin.current = event.pointerType; }}
        onMouseMoveCapture={event => { if (pointerOrigin.current !== null && pointerOrigin.current !== 'mouse') event.stopPropagation(); }}
        onMouseOutCapture={event => { if (pointerOrigin.current !== null && pointerOrigin.current !== 'mouse') event.stopPropagation(); }}
        onPointerLeave={event => { if (event.pointerType === 'mouse' && inspectionSource.current === 'mouse') inspect(null); }}
        onBlur={() => { if (inspectionSource.current !== 'mouse') inspect(null); }} onKeyDown={event => {
          pointer.current = null;
          if (!data.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Escape' ? null : event.key === 'Home' ? 0 : event.key === 'End' ? data.length - 1 : Math.max(0, Math.min(data.length - 1, (index ?? data.length - 1) + (event.key === 'ArrowLeft' ? -1 : 1)));
          inspect(next, 'keyboard');
        }} />
      {readingless && !loading && <p className="chart-plot-message">No data yet</p>}
      {selected && <motion.div ref={tip} className="bar-tip popover-panel" data-chart-tooltip aria-hidden="true" style={{ x: tipSpringX, y: tipSpringY }}>
        <p className={tipStyles.tipTitle}>{selected.label}</p>
        {listed.map(part => tipRow(part.key, single && !collapsed ? 'Value' : part.label, selected.values[part.key]!, single ? undefined : part.color))}
        {!listed.length && <p className={tipStyles.tipRow}><span className={tipStyles.tipName}>{totalOf(selected) === undefined ? 'No reading' : 'None'}</span></p>}
        {total !== undefined && listed.length > 0 && <div className="bar-tip-total">{tipRow(TOTAL, 'Total', total)}</div>}
        {selected.values.target !== undefined && tipRow('target', block.target_label ?? 'Target', selected.values.target, single ? undefined : 'var(--chart-reference)')}
      </motion.div>}
    </div>
  </>;
}
