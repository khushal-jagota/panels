import { DAY } from "../days";
import type { GridEvent } from "./events";

export interface Placed { event: GridEvent; top: number; height: number; column: number; columns: number; span: number }
/** Events at the same time stand side by side, and each takes the room that is free on its right. */
export function placeDay(list: readonly GridEvent[], day: number, least: number): Placed[] {
  const sorted = list.map((event) => {
    const top = Math.max(0, event.start - day * DAY), bottom = Math.min(DAY, event.end - day * DAY);
    return { event, top, height: Math.max(least, bottom - top), column: 0, columns: 1, span: 1 };
  }).sort((a, b) => a.top - b.top || b.height - a.height);
  const meets = (a: Placed, b: Placed) => a.top < b.top + b.height && b.top < a.top + a.height;
  let group: Placed[] = [], end = -1;
  const close = () => {
    const columns = Math.max(1, ...group.map((one) => one.column + 1));
    for (const one of group) {
      one.columns = columns;
      while (one.column + one.span < columns && !group.some((other) => other !== one && other.column === one.column + one.span && meets(one, other))) one.span++;
    }
  };
  for (const one of sorted) {
    if (one.top >= end) { close(); group = []; }
    while (group.some((other) => other.column === one.column && meets(one, other))) one.column++;
    group.push(one);
    end = Math.max(end, one.top + one.height);
  }
  close();
  return sorted;
}

export const isLong = (event: GridEvent): boolean => event.whole || event.end - event.start >= DAY;
export interface Bar { event: GridEvent; from: number; to: number; lane: number; before: boolean; after: boolean }
/** Long events keep one lane over all their days. `days` can have gaps, such as a hidden weekend. An event that
 *  lies only in the gap has no bar, and one that runs into it shows that it goes on. */
export function placeBars(list: readonly GridEvent[], days: readonly number[]): Bar[] {
  const bars: Bar[] = [];
  const rank = (event: GridEvent) => event.workplace ? 0 : event.agent !== null ? 2 : 1;
  const sorted = [...list].sort((a, b) => rank(a) - rank(b) || a.start - b.start || b.end - b.start - (a.end - a.start) || (a.key < b.key ? -1 : 1));
  for (const event of sorted) {
    const first = Math.floor(event.start / DAY), last = Math.max(first, Math.ceil(event.end / DAY) - 1);
    const from = days.findIndex((day) => day >= first && day <= last), to = days.findLastIndex((day) => day >= first && day <= last);
    if (from < 0) continue;
    let lane = 0;
    while (bars.some((bar) => bar.lane === lane && bar.from <= to && bar.to >= from)) lane++;
    bars.push({ event, from, to, lane, before: first < days[from]!, after: last > days[to]! });
  }
  return bars;
}
