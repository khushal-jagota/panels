import type { ChartBlock, ChartSeries } from '../../pageKit/contracts';

export type ChatChartSpec = Pick<ChartBlock, 'title' | 'unit' | 'format' | 'stacked'> & {
  kind: 'bar' | 'line';
  series: Array<Pick<ChartSeries, 'name' | 'points'>>;
};

export type MarkdownChart = { block: ChartBlock; source: string };
