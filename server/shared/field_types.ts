/**
 * How each type of field of the notebook reads a value. The home sorts by it, and a screen shows a
 * typed value with it before the home answers.
 */
import { same_form } from './contact_addresses.ts';
import type { Choice, FieldType, Meaning, Value } from './notebook.ts';

/** `made_from` holds the words from which a new type made this choice. They stand in the values. */
export interface KnownChoice extends Choice {
  readonly made_from?: string | null;
}
const folded = (words: string): string => words.trim().toLowerCase();
export const same_words = (one: string, other: string): boolean => folded(one) === folded(other);

export const choice_with_words = <One extends Pick<KnownChoice, 'name' | 'made_from'>>(
  choices: readonly One[],
  words: string,
): One | undefined =>
  choices.find(({ made_from }) => made_from != null && same_words(made_from, words)) ??
  choices.find(({ name }) => same_words(name, words));

/** Null is empty, also for a choice that somebody deleted. Links stay links in each type. */
export function meaning_of(
  type: FieldType,
  choices: readonly KnownChoice[],
  value: Value,
): Meaning | null {
  if (value.is === 'links') return value;
  if (value.is === 'checked' && type.is === 'check') return { is: 'checked' };
  const choice =
    value.is === 'choice' ? choices.find(({ id }) => id === value.choice_id) : undefined;
  if (value.is === 'choice' && !choice) return null;
  const words = value.is === 'written' ? value.words : (choice?.name ?? 'Yes');
  const known = type.is === 'choice' ? (choice ?? choice_with_words(choices, words)) : undefined;
  if (known) return { is: 'choice', choice_id: known.id };
  return meaning_of_words(type, words) ?? { is: 'does_not_fit', words };
}
/** Null if the words do not fit. */
function meaning_of_words(type: FieldType, words: string): Meaning | null {
  const clean = words.trim();
  switch (type.is) {
    case 'text':
      return { is: 'text', text: words };
    case 'number':
      return number_meaning(read_number(clean));
    case 'money':
      return number_meaning(read_money(clean, type.currency));
    case 'date':
      return is_day(clean) ? { is: 'day', day: clean } : null;
    case 'check':
      return /^(?:yes|true|x|1|✓)$/i.test(clean) ? { is: 'checked' } : null;
    case 'mail':
      return same_form(clean).kind === 'mail' || /^@[^\s@]+\.[^\s@]+$/.test(clean)
        ? { is: 'text', text: words }
        : null;
    case 'phone':
      return ['phone', 'uncertain'].includes(same_form(clean).kind)
        ? { is: 'text', text: words }
        : null;
    default:
      return null;
  }
}
const number_meaning = (number: number | null): Meaning | null =>
  number === null ? null : { is: 'number', number };

/** `1,200` and `1,200.50`, `1.200,50`, `1 200`, and `1,5` or `1.5` for one and a half. */
function read_number(words: string): number | null {
  const text = words.replace(/[\s'’]/g, '').replace(/^\u2212/, '-');
  let plain: string;
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) plain = text.replaceAll(',', '');
  else if (/^-?\d{1,3}(?:(?:\.\d{3})+,\d+|(?:\.\d{3}){2,})$/.test(text))
    plain = text.replaceAll('.', '').replace(',', '.');
  else plain = text.replace(',', '.');
  return /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(plain) ? Number(plain) : null;
}
/** The sign or the code of another currency does not fit. No sign at all means this currency. */
function read_money(words: string, currency: string): number | null {
  const parts = /^([-\u2212]?)([^\d.,\u2212-]*)([-\u2212]?[\d.,\s'’]*\d)([^\d]*)$/u.exec(words);
  if (!parts) return null;
  const [, minus, before, amount, after] = parts as unknown as [string, ...string[]];
  const signs = [before!, after!].map((sign) => sign.trim()).filter(Boolean);
  if (signs.some((sign) => sign.toUpperCase() !== currency && sign !== sign_of(currency)))
    return null;
  const number = read_number(amount!);
  return number !== null && minus ? -number : number;
}
/** To find one takes longer than to read a number, and a long list has many. */
const signs = new Map<string, string>();
function sign_of(currency: string): string {
  const known = signs.get(currency);
  if (known !== undefined) return known;
  const style = { style: 'currency', currency, currencyDisplay: 'narrowSymbol' } as const;
  const parts = new Intl.NumberFormat('en', style).formatToParts(0);
  const sign = parts.find(({ type }) => type === 'currency')!.value;
  signs.set(currency, sign);
  return sign;
}
/** A real day, such as `2027-02-28`. */
function is_day(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}
