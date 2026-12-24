import React, { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { ChartBlock, HeadlineStatus } from '../../pageKit/contracts';
import { motionTokens } from '../lib/chart-motion';
import type { LineChartDatum } from './line-chart-integrated';

const LONGEST_WHOLE_LIST = 9, SHORTENED = 8;

export function NamedRows({ data, valueKey, sorted, domain, toneOf, activeKey, onActive, format, formatScale }: {
  data: LineChartDatum[]; valueKey: string; sorted: boolean; domain: ChartBlock['domain']; toneOf: (d: LineChartDatum) => HeadlineStatus;
  activeKey: string | null; onActive: (d: LineChartDatum | null) => void; format: (value: number) => string; formatScale: (value: number) => string;
}) {
  const [all, setAll] = useState(false), reduce = useReducedMotion();
  const items = sorted ? [...data].sort((a, b) => (b.values[valueKey] ?? -Infinity) - (a.values[valueKey] ?? -Infinity)) : data;
  const long = items.length > LONGEST_WHOLE_LIST;
  const scaleTarget = data.find(datum => datum.values.target !== undefined)?.values.target;
  const low = domain?.[0] ?? 0;
  const high = domain?.[1] ?? (Math.max(...data.flatMap(datum => [datum.values[valueKey] ?? 0, datum.values.target ?? 0])) || 1);
  const share = (value: number) => Math.max(0, Math.min(1, (value - low) / (high - low))) * 100;
  return <>
    <div className="bar-rows" data-inspecting={activeKey !== null || undefined}>{(long && !all ? items.slice(0, SHORTENED) : items).map(datum => {
      const value = datum.values[valueKey], target = datum.values.target, tone = toneOf(datum), reading = value === undefined ? '—' : format(value);
      return <button type="button" className="bar-row" key={datum.key} data-active={datum.key === activeKey || undefined}
        aria-label={`${datum.label}: ${value === undefined ? 'No reading' : reading}${target === undefined ? '' : `, target ${format(target)}`}`}
        onPointerEnter={event => { if (event.pointerType !== 'touch') onActive(datum); }} onPointerLeave={event => { if (event.pointerType !== 'touch') onActive(null); }} onClick={event => event.currentTarget.focus()} onFocus={() => onActive(datum)} onBlur={() => onActive(null)}>
        <span className="bar-row-name" title={datum.label}>{datum.label}</span>
        <span className="bar-row-track">
          <motion.span className="bar-row-fill" data-verdict={tone === 'good' ? 'met' : tone === 'neutral' ? 'unknown' : 'missed'}
            style={{ minWidth: value !== undefined && value > low ? 3 : 0 }} initial={reduce ? false : { width: '0%' }} animate={{ width: `${value === undefined ? 0 : share(value)}%` }}
            transition={reduce ? { duration: 0 } : { duration: motionTokens.duration.bar, ease: [...motionTokens.ease.inOut] }} />
          {target !== undefined && <span className="bar-row-target" style={{ left: `${share(target)}%` }} />}
        </span>
        <span className="bar-row-value">{reading}</span>
      </button>;
    })}
    {domain && <div className="bar-rows-scale" aria-hidden="true"><span /><span><i style={{ left: 0 }}>{formatScale(low)}</i>
      {scaleTarget !== undefined && <i style={{ left: `${share(scaleTarget)}%` }}>target {formatScale(scaleTarget)}</i>}</span><span /></div>}</div>
    {long && <button type="button" className="bar-rows-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}
  </>;
}
