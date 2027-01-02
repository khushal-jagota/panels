import type { EditableRule } from "../../../../../server/shared/calendar.ts";
import { DAY, length, MONTHS, numberOf, parts, WEEKDAYS } from "../days";

export interface Bit { text: string; bold?: boolean; link?: string }
const LINKS = /(\*\*[^*]+\*\*|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|https?:\/\/[^\s<>]*[^\s<>.,;:!?)])/i;
/** With the code of its country, or as a person writes it at home: 020 7946 0100, (212) 555-0100. */
const PHONE = /((?:\+|\b00)[1-9](?:[\s().-]{0,2}\d){6,13}|(?<![\d/.:-])\(?0\d{2,4}\)?(?:[\s-]?\d){6,8}(?![\d/:])|(?<![\d/.:-])(?:\(\d{3}\)\s?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?![\d/:]))/;
export const phoneLink = (number: string): string => `tel:${number.replace(/\(0\)/, "").replace(/[^+\d]/g, "")}`;
const phones = (text: string): Bit[] => text.split(PHONE).filter(Boolean).map((part) => PHONE.test(part) ? { text: part, link: phoneLink(part) } : { text: part });
/** One line of text: **bold**, [words](address), plain addresses and telephone numbers. */
export const bits = (line: string): Bit[] => line.split(LINKS).filter(Boolean).flatMap((part): Bit[] => {
  const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
  return part.length > 4 && part.startsWith("**") && part.endsWith("**") ? [{ text: part.slice(2, -2), bold: true }] : link ? [{ text: link[1]!, link: link[2]! }] : /^https?:\/\//i.test(part) ? [{ text: part, link: part }] : phones(part);
});

const nth = (d: number): string => `${d}${d % 100 > 10 && d % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][d % 10] ?? "th"}`;
const ORDER = ["first", "second", "third", "fourth", "fifth"];
const listed = (words: string[]): string => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
/** "Every second week on Tuesday and Thursday, until 22 February". `day` is the day that is open. */
export function ruleWords({ every, step, weekdays, nth: place, ends }: EditableRule, day: number): string {
  const { d, m, w, y } = parts(day), each = step === 1 ? `Every ${every}` : step === 2 ? `Every second ${every}` : `Every ${step} ${every}s`;
  const days = weekdays.length ? [...weekdays].sort((a, b) => (a + 6) % 7 - (b + 6) % 7) : [w];
  const how = every === "weekday" ? "Every weekday" : every === "week" ? `${each} on ${listed(days.map((one) => WEEKDAYS[one]!))}`
    : every === "month" ? `${each} on the ${place === null ? nth(d) : `${place === -1 ? "last" : ORDER[place - 1]} ${WEEKDAYS[w]}`}` : every === "year" ? `${each} on ${d} ${MONTHS[m]}` : each;
  if (ends.is === "after") return `${how}, ${ends.times} times`;
  if (ends.is === "never") return how;
  const last = parts(numberOf(ends.last));
  return `${how}, until ${last.d} ${MONTHS[last.m]}${last.y === y ? "" : ` ${last.y}`}`;
}
export function remindWords(minutes: number): string {
  if (!minutes) return "At the start";
  const weeks = minutes / (7 * DAY);
  return `${Number.isInteger(weeks) ? (weeks === 1 ? "1 week" : `${weeks} weeks`) : minutes === 60 ? "1 hour" : minutes < 60 ? `${minutes} minutes` : length(minutes)} before`;
}
/** "Europe/London" is "London". */
export const cityOf = (zone: string): string => zone.split("/").at(-1)!.replaceAll("_", " ");
