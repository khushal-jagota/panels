/** Reads and writes the text of a CSV file, and guesses what stands in a column. */
import type { ChoiceSettings, FieldType, Value } from '../../shared/notebook.ts';
import { meaning_of } from '../../shared/field_types.ts';
import { same_form } from '../../shared/contact_addresses.ts';
import { choice_from_words } from './choices.ts';

/** One line of a CSV file. */
export const csv_line = (cells: readonly string[]): string =>
  cells.map((cell) => (/[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)).join(',');

/** With tabs, semicolons or commas, whichever the first line has most. Empty lines are left out. */
export function cells_of(table: string): string[][] {
  const text = table.replace(/^\uFEFF/, '');
  const first = text.slice(0, /\r?\n|$/.exec(text)!.index);
  const often = (sign: string): number => first.split(sign).length;
  const between = ['\t', ';', ','].reduce((best, sign) =>
    often(sign) > often(best) ? sign : best,
  );
  // A cell stands in quotes or ends at the next sign. Two quotes in quotes are one.
  const cell = new RegExp(
    `(?:\\s*"((?:[^"]|"")*)"[^${between}\\r\\n]*|([^${between}\\r\\n]*))(${between}|\\r?\\n|\\r|$)`,
    'y',
  );
  const rows: string[][] = [[]];
  while (cell.lastIndex < text.length) {
    const [, quoted, plain, end] = cell.exec(text) as unknown as [
      string,
      ...(string | undefined)[],
    ];
    rows.at(-1)!.push((quoted?.replaceAll('""', '"') ?? plain!).trim());
    if (end !== between) rows.push([]);
  }
  return rows.filter((row) => row.some(Boolean));
}

const SIGNS = ['EUR', 'USD', 'GBP', 'CHF', 'JPY'];
const fits = (type: FieldType, words: readonly string[]): boolean =>
  words.every((one) => meaning_of(type, [], written(one))?.is !== 'does_not_fit');
export const written = (words: string): Value => ({ is: 'written', words });

/** The type of a column from all that stands in it, and the choices if it has few different words. */
export function guess_type(all: readonly string[]): {
  readonly type: FieldType;
  readonly choices: readonly ChoiceSettings[];
} {
  const words = all.filter(Boolean);
  const plain = (type: FieldType) => ({ type, choices: [] });
  if (!words.length) return plain({ is: 'text' });
  const date: FieldType = { is: 'date', every_year: false, remind_on_the_day: false };
  if (fits(date, words)) return plain(date);
  if (fits({ is: 'mail' }, words)) return plain({ is: 'mail' });
  if (words.every((one) => same_form(one).kind === 'phone')) return plain({ is: 'phone' });
  if (fits({ is: 'number' }, words)) return plain({ is: 'number' });
  const currency = [...SIGNS, ...Intl.supportedValuesOf('currency')].find((code) =>
    fits({ is: 'money', currency: code }, words),
  );
  if (currency) return plain({ is: 'money', currency });
  const different = [...new Map(words.map((one) => [one.toLowerCase(), one])).values()];
  if (words.length > 3 && different.length <= Math.min(8, words.length / 2))
    return { type: { is: 'choice' }, choices: different.map(choice_from_words) };
  return plain({ is: 'text' });
}
