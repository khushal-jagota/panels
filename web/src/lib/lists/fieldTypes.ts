import type { Field, FieldType } from "../../../../server/shared/notebook.ts";
import { FIRST_CURRENCY } from "../../../../server/shared/notebook.ts";
import type { IconName } from "./Icon.svelte";

/** For choices, one after the other. */
export const COLOURS = ["sky", "ochre", "violet", "green", "magenta", "teal", "orange", "red"];

interface TypeLook {
  readonly name: string;
  readonly icon: IconName;
  /** The usual width of a column, in pixels. */
  readonly width: number;
}
const LOOKS: { readonly [Is in FieldType["is"]]: TypeLook } = {
  text: { name: "Text", icon: "text", width: 200 },
  number: { name: "Number", icon: "number", width: 116 },
  money: { name: "Money", icon: "money", width: 116 },
  date: { name: "Date", icon: "date", width: 130 },
  choice: { name: "Choice", icon: "choice", width: 130 },
  check: { name: "Check", icon: "checkbox", width: 100 },
  link: { name: "Link", icon: "link", width: 220 },
  mail: { name: "Mail", icon: "mail", width: 200 },
  phone: { name: "Phone", icon: "phone", width: 160 },
  linked_date: { name: "Date", icon: "date", width: 150 },
  link_back: { name: "Link", icon: "link", width: 220 }
};
export const lookOf = ({ type }: Pick<Field, "type">): TypeLook => LOOKS[type.is];

/** What a person can choose, each as it starts. */
export const FIRST_TYPES: readonly FieldType[] = [
  { is: "text" },
  { is: "number" },
  { is: "money", currency: FIRST_CURRENCY },
  { is: "date", every_year: false, remind_on_the_day: false },
  { is: "choice" },
  { is: "check" },
  { is: "link", only: null, brings_messages: null },
  { is: "mail" },
  { is: "phone" }
];

const MOST_USED = ["EUR", "USD", "GBP", "CHF", "JPY", "INR"];
const names = new Intl.DisplayNames("en", { type: "currency" });
export const currencyName = (code: string): string => names.of(code) ?? code;
/** By code or name. Without words, those that most people use, and the one that stands now. */
export function findCurrencies(words: string, now: string): readonly string[] {
  const typed = words.trim().toLowerCase();
  if (!typed) return [...new Set([now, ...MOST_USED])];
  return [...new Set([...MOST_USED, ...Intl.supportedValuesOf("currency")])].filter((code) => code.toLowerCase().startsWith(typed) || currencyName(code).toLowerCase().includes(typed)).slice(0, 8);
}
