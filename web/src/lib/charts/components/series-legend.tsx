import React from 'react';

type LegendEntry = { key: string; label: string; color?: string; dashed?: boolean };

export function SeriesLegend({ series, inset = 0, hidden, onToggle }: { series: LegendEntry[]; inset?: number; hidden?: string[]; onToggle?: (key: string) => void }) {
  if (series.length < 2) return null;
  const swatch = (item: LegendEntry) => <span className="snapshot-legend-swatch" data-dashed={item.dashed || undefined} style={{ '--series': item.color } as React.CSSProperties} aria-hidden="true" />;
  return <ul className="snapshot-legend" data-toggles={onToggle ? true : undefined} aria-label={onToggle ? 'Lines' : 'Chart legend'} style={inset > 0 ? { paddingInlineStart: `${inset}px` } : undefined}>{series.map(item =>
    <li key={item.key}>{onToggle
      ? <button type="button" aria-pressed={!hidden?.includes(item.key)} onClick={() => onToggle(item.key)}>{swatch(item)}{item.label}</button>
      : <>{swatch(item)}{item.label}</>}</li>
  )}</ul>;
}
