export interface MonthEdges {
  readonly name: string;
  readonly days: number;
  /** Unix seconds. The month ends just before `to`. */
  readonly from: number;
  readonly to: number;
}
const text_of = (year: number, index: number) => `${year}-${String(index).padStart(2, '0')}`;

export function month_before(month: string): string {
  const [year, index] = month.split('-').map(Number) as [number, number];
  return index === 1 ? text_of(year - 1, 12) : text_of(year, index - 1);
}
/** The month of a moment, where the person is. */
export function month_at(seconds: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(seconds * 1000);
  const part = (type: string) => parts.find((one) => one.type === type)!.value;
  return `${part('year')}-${part('month')}`;
}
export const month_name = (month: string) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });

function midnight(year: number, index: number, zone: string): number {
  const guess = Date.UTC(year, index - 1, 1);
  const shown = new Date(guess).toLocaleString('sv-SE', { timeZone: zone });
  return (guess - (Date.parse(shown.replace(' ', 'T') + 'Z') - guess)) / 1000;
}
export function month_edges(month: string, zone: string): MonthEdges {
  const [year, index] = month.split('-').map(Number) as [number, number];
  return {
    name: month_name(month),
    days: new Date(Date.UTC(year, index, 0)).getUTCDate(),
    from: midnight(year, index, zone),
    to: index === 12 ? midnight(year + 1, 1, zone) : midnight(year, index + 1, zone),
  };
}
