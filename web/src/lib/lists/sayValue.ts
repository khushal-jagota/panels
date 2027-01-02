import { monthName, type Day } from "../../../../server/shared/dates.ts";
import type { FieldType } from "../../../../server/shared/notebook.ts";

const all = new Intl.NumberFormat("en", { maximumFractionDigits: 20 });
const monies = new Map<string, Intl.NumberFormat>();

/** `€1,200` and `€1,200.50` for money, `1,200.5` for a number. */
export function sayNumber(type: FieldType, number: number): string {
  if (type.is !== "money") return all.format(number);
  let money = monies.get(type.currency);
  if (!money) {
    money = new Intl.NumberFormat("en", { style: "currency", currency: type.currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: 20, trailingZeroDisplay: "stripIfInteger" } as Intl.NumberFormatOptions);
    monies.set(type.currency, money);
  }
  return money.format(number);
}

/** `14 March` for a day that comes each year, `7 Jan` in this year and `7 Jan 2026` in another one. */
export function sayDay(type: FieldType, day: Day, today: Day): string {
  const date = Number(day.slice(8));
  if (type.is === "date" && type.every_year) return `${date} ${monthName(day)}`;
  const year = day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`;
  return `${date} ${monthName(day).slice(0, 3)}${year}`;
}
